#Requires -Version 7.2
# Verify public release assets without executing the installer or modifying certificate stores.
param([string]$OutputDirectory = 'bundle')
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$pkg = Get-Content packaging/windows/package.json -Raw | ConvertFrom-Json
$version = $pkg.version
if ($version -notmatch '^\d+\.\d+\.\d+$' -or $pkg.name -cne '@xuge1324652022-boop/personal-hub-desktop') { throw 'Invalid package identity' }
$tag = "v$version"
if ($env:GITHUB_EVENT_NAME -eq 'release' -and $env:GITHUB_REF -ne "refs/tags/$tag") { throw 'Wrong release tag' }
$signers = (Resolve-Path packaging/windows/release-signers).Path.Replace('\','/')
git -c gpg.format=ssh -c "gpg.ssh.allowedSignersFile=$signers" verify-tag $tag
if ($LASTEXITCODE) { throw 'Untrusted release tag' }
$target = git rev-parse "$tag^{commit}"
if ($LASTEXITCODE -or ($env:GITHUB_EVENT_NAME -eq 'release' -and $target -ne $env:GITHUB_SHA)) { throw 'Unexpected release commit' }
# A manual retry may use a later workflow, but the packaged files must match the signed release.
git diff --exit-code $target HEAD -- LICENSE packaging/windows
if ($LASTEXITCODE) { throw 'Package metadata differs from signed release' }
$body = git tag -l $tag --format='%(contents:body)'
$dir = (New-Item -Type Directory -Path $OutputDirectory).FullName
$exe = "Personal-Hub-$version-Windows-x64-Signed-Setup.exe"
$base = "https://github.com/xuge1324652022-boop/personal-hub-2/releases/download/$tag"
$sum = 'SHA256SUMS-Signed.txt'
foreach ($file in @($sum,$exe,'allowed_signers','PersonalHub-Local.cer')) {
    curl.exe -fsSL --proto '=https' --proto-redir '=https' --retry 3 --max-time 240 "$base/$file" -o "$dir/$file"
    if ($LASTEXITCODE) { throw "Download failed for $file" }
    if ($file -eq $sum) { continue }
    $hash = (Get-FileHash -LiteralPath "$dir/$file" -Algorithm SHA256).Hash.ToLowerInvariant()
    $line = "$hash  $file"
    if ($body -cnotcontains $line -or (Get-Content "$dir/$sum") -cnotcontains $line) { throw "Hash mismatch for $file" }
    Write-Host $line
}
if ((Get-Content "$dir/$sum").Count -ne 3) { throw 'Unexpected checksum entries' }
$signature = Get-AuthenticodeSignature -LiteralPath "$dir/$exe"
$leaf = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new("$dir/PersonalHub-Local.cer")
if (!$signature.SignerCertificate -or $signature.SignerCertificate.Thumbprint -ne $leaf.Thumbprint) { throw 'Unexpected signer' }
if ($leaf.Thumbprint -eq '5FA4E72BF24617A7B2BC77F4A51ADE064D8545E3' -and $signature.Status -in 'UnknownError','NotTrusted','Valid') {
    Write-Warning 'Known self-signed build. File integrity checked against signed tag. Public trust is not established.'
} elseif ($signature.Status -ne 'Valid' -or !$signature.TimeStamperCertificate) {
    throw 'Expected a trusted, timestamped Authenticode signature'
}
Copy-Item LICENSE,packaging/windows/package.json,packaging/windows/README.md -Destination $dir

