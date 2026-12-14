//! 保存并读取 Steam 接口缓存，供查询与同步复用。

use super::SteamOwnedGame;
use std::collections::BTreeMap;

const APPS: [&str; 5] = ["UserLocalConfigStore", "Software", "Valve", "Steam", "apps"];

fn tokens(input: &str) -> impl Iterator<Item = &str> {
  let mut rest = input.trim_start_matches('\u{feff}');
  std::iter::from_fn(move || loop {
    rest = rest.trim_start();
    let first = *rest.as_bytes().first()?;
    if rest.starts_with("//") {
      rest = rest.split_once('\n').map_or("", |(_, tail)| tail);
    } else if first == b'{' || first == b'}' {
      let (token, tail) = rest.split_at(1);
      rest = tail;
      return Some(token);
    } else if first == b'"' {
      let mut escaped = false;
      let end = rest.as_bytes().iter().enumerate().skip(1).find_map(|(index, &byte)| {
        let closing = byte == b'"' && !escaped;
        escaped = byte == b'\\' && !escaped;
        closing.then_some(index)
      })?;
      let token = &rest[..=end];
      rest = &rest[end + 1..];
      return Some(token);
    } else {
      let end = rest.find(|ch: char| ch.is_whitespace() || matches!(ch, '{' | '}' | '"'))
        .unwrap_or(rest.len());
      let (token, tail) = rest.split_at(end);
      rest = tail;
      return Some(token);
    }
  })
}

fn unquote(token: &str) -> &str {
  token.strip_prefix('"').and_then(|value| value.strip_suffix('"')).unwrap_or(token)
}

fn read_playtime(input: &str) -> Vec<SteamOwnedGame> {
  let mut parts = tokens(input);
  let mut path = Vec::new();
  let mut games = BTreeMap::new();

  while let Some(key) = parts.next() {
    if key == "}" {
      if path.pop().is_none() { return Vec::new(); }
      continue;
    }
    let Some(value) = parts.next() else { return Vec::new(); };
    let key = unquote(key);
    if value == "{" {
      path.push(key);
      continue;
    }
    if value == "}" { return Vec::new(); }
    if path.len() != APPS.len() + 1 ||
      !path.iter().zip(APPS).all(|(part, expected)| part.eq_ignore_ascii_case(expected)) {
      continue;
    }

    let Some(appid) = path.last().and_then(|id| id.parse::<u32>().ok()).filter(|id| *id > 0) else {
      continue;
    };
    let Ok(number) = unquote(value).parse::<i64>() else { continue; };
    if number < 0 { continue; }
    let row = games.entry(appid).or_insert_with(|| SteamOwnedGame {
      appid: u64::from(appid),
      name: match appid {
        1905180 => "OBS Studio".to_string(),
        431960 => "Wallpaper Engine".to_string(),
        _ => format!("Steam App {appid}"),
      },
      playtime_forever_minutes: 0,
      playtime_2weeks_minutes: None,
      rtime_last_played: None,
      has_appinfo: false,
    });
    if key.eq_ignore_ascii_case("Playtime") {
      row.playtime_forever_minutes = number;
    } else if key.eq_ignore_ascii_case("Playtime2w") {
      row.playtime_2weeks_minutes = Some(number);
    } else if key.eq_ignore_ascii_case("LastPlayed") && number > 0 {
      row.rtime_last_played = Some(number);
    }
  }

  if !path.is_empty() { return Vec::new(); }
  games.into_values().filter(|row| row.playtime_forever_minutes > 0).collect()
}

// Steam appinfo v29 stores a shared key table and length-prefixed records.
// Only resolve common/name for apps already found in the user's playtime list.
#[cfg(windows)]
fn resolve_names(root: &std::path::Path, games: &mut [SteamOwnedGame]) -> Option<()> {
  use std::io::{Read, Seek, SeekFrom, BufReader};
  fn number(r: &mut impl Read) -> Option<u32> {
    let mut bytes = [0; 4];
    r.read_exact(&mut bytes).ok()?;
    Some(u32::from_le_bytes(bytes))
  }
  let mut file = BufReader::new(std::fs::File::open(root.join("appcache/appinfo.vdf")).ok()?);
  if number(&mut file)? != 0x07564429 { return None; }
  file.seek(SeekFrom::Start(8)).ok()?;
  let mut buf = [0; 8];
  file.read_exact(&mut buf).ok()?;
  let table = u64::from_le_bytes(buf);
  let length = file.get_ref().metadata().ok()?.len();
  if table < 16 || table > length || length - table > 8_388_608 { return None; }
  file.seek(SeekFrom::Start(table)).ok()?;
  let count = number(&mut file)?;
  let mut keys = Vec::new();
  file.by_ref().take(8_388_608).read_to_end(&mut keys).ok()?;
  let index = |key: &[u8]| keys.split(|b| *b == 0).take(count as usize)
    .position(|k| k == key).map(|v| (v as u32).to_le_bytes());
  let common = index(b"common")?;
  let name = index(b"name")?;
  let wanted: std::collections::HashMap<_,_> = games.iter().enumerate().map(|(i,g)|(g.appid,i)).collect();
  let mut pos = 16;
  for _ in 0..200_000 {
    if pos + 8 > table { break; }
    file.seek(SeekFrom::Start(pos)).ok()?;
    let id = number(&mut file)?;
    if id == 0 { break; }
    let size = u64::from(number(&mut file)?);
    pos = pos.checked_add(size + 8)?;
    if pos > table || size < 60 { break; }
    let Some(&i) = wanted.get(&u64::from(id)) else { continue };
    file.seek(SeekFrom::Current(60)).ok()?;
    let mut data = vec![0; (size-60).min(4096) as usize];
    file.read_exact(&mut data).ok()?;
    let Some(start) = data.windows(5).position(|v| v[0]==0 && v[1..]==common) else { continue };
    let Some(offset) = data[start+5..].windows(5).position(|v| v[0]==1 && v[1..]==name) else { continue };
    let bytes = &data[start+10+offset..];
    let Some(end) = bytes.iter().position(|v| *v == 0).filter(|n| *n>0 && *n<=512) else { continue };
    if let Ok(title) = std::str::from_utf8(&bytes[..end]) {
      if !title.chars().any(char::is_control) {
        games[i].name = title.to_owned();
        games[i].has_appinfo = true;
      }
    }
  }
  Some(())
}

#[cfg(target_os = "windows")]
pub(super) fn read_linked_account(steam_id: &str) -> Vec<SteamOwnedGame> {
  use std::io::Read;
  use std::path::PathBuf;

  const STEAM_ID_BASE: u64 = 76561197960265728;
  const MAX_BYTES: u64 = 16 * 1024 * 1024;
  let read = || -> Option<Vec<SteamOwnedGame>> {
    let account = steam_id.parse::<u64>().ok()?.checked_sub(STEAM_ID_BASE)?;
    let account = u32::try_from(account).ok().filter(|id| *id > 0)?;
    let key = windows_registry::CURRENT_USER.open(r"Software\Valve\Steam").ok()?;
    let root = PathBuf::from(key.get_string("SteamPath").ok()?);
    let file = root.join("userdata").join(account.to_string()).join("config").join("localconfig.vdf");
    let mut input = Vec::new();
    std::fs::File::open(file).ok()?.take(MAX_BYTES + 1).read_to_end(&mut input).ok()?;
    if input.len() as u64 > MAX_BYTES { return None; }
    let mut games = read_playtime(&String::from_utf8_lossy(&input));
    let _ = resolve_names(&root, &mut games);
    for game in &mut games {
      if game.has_appinfo { continue; }
      let path = format!(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Steam App {}",game.appid);
      if let Some(name) = windows_registry::LOCAL_MACHINE.open(&path).ok()
        .and_then(|k| k.get_string("DisplayName").ok()).filter(|s| !s.trim().is_empty()) {
        game.name = name;
        game.has_appinfo = true;
      }
    }
    Some(games)
  };
  read().unwrap_or_default()
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn takes_positive_playtime_from_the_linked_accounts_steam_apps_tree() {
    let games = read_playtime(r#"
      "UserLocalConfigStore" {
        // A similarly named section at a different level is ignored.
        "apps" { "1" { "Playtime" "2000" } }
        "Software" { "Valve" { "Steam" { "apps" {
          "1905180" { "OverlayAppEnable" "1" "Playtime" "10336" "LastPlayed" "101" }
          "431960" { "Playtime2w" "10" "Playtime" "200" }
          "200" { "Playtime" "0" }
          "201" { "Playtime" "-1" }
          "202" { "Nested" { "Playtime" "999" } }
          "203" { "Field" "escaped \" text" "Playtime" "1" }
        } } } }
      }
    "#);
    assert_eq!(games.iter().map(|game| game.appid).collect::<Vec<_>>(), [203, 431960, 1905180]);
    assert_eq!(games[1].playtime_2weeks_minutes, Some(10));
    assert_eq!(games[2].name, "OBS Studio");
    assert_eq!(games[2].playtime_forever_minutes, 10336);
    assert_eq!(games[2].rtime_last_played, Some(101));
    assert!(read_playtime(r#""UserLocalConfigStore" {"#).is_empty());
  }
}

