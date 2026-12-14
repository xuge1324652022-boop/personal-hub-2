#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/docker"
umask 077
compose=(docker compose -f docker-compose.yml -f docker-compose.caddy.yml -f cloud.yml)
case "${1:-}" in
  init)
    domain="${2:-}"
    [[ "$domain" =~ ^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$ && "$domain" != *..* ]] || { echo '请提供小写服务域名'; exit 2; }
    [[ ! -e .env && ! -e volumes/db/data/PG_VERSION ]] || { echo '已有配置或数据库，停止初始化'; exit 1; }
    command -v openssl >/dev/null
    docker compose version >/dev/null
    cp .env.example .env
    sh utils/generate-keys.sh --update-env >/dev/null
    sh utils/add-new-auth-keys.sh --update-env >/dev/null
    sed -i -e "s|^PROXY_DOMAIN=.*|PROXY_DOMAIN=$domain|" \
      -e "s|^SUPABASE_PUBLIC_URL=.*|SUPABASE_PUBLIC_URL=https://$domain|" \
      -e "s|^API_EXTERNAL_URL=.*|API_EXTERNAL_URL=https://$domain/auth/v1|" \
      -e "s|^SITE_URL=.*|SITE_URL=https://$domain|" \
      -e 's|^ADDITIONAL_REDIRECT_URLS=.*|ADDITIONAL_REDIRECT_URLS=http://127.0.0.1:18927/oauth/google,personalhub://auth/callback|' \
      -e 's/^ENABLE_PHONE_SIGNUP=.*/ENABLE_PHONE_SIGNUP=false/' .env
    {
      printf '\nAUTOMATION_RECIPIENT_HMAC_SECRET=%s\n' "$(openssl rand -hex 32)"
      printf 'HUB_CRON_SECRET=%s\n' "$(openssl rand -hex 32)"
      printf 'STRAVA_TOKEN_KEY=%s\n' "$(openssl rand -base64 32)"
    } >> .env
    chmod 600 .env
    echo "请在 docker/.env 配置 SMTP。Google 回调为 https://$domain/auth/v1/callback"
    ;;
  start)
    [[ -s .env ]] && grep -Eq '^SUPABASE_PUBLISHABLE_KEY=sb_publishable_[A-Za-z0-9_-]+$' .env || { echo '请先完成初始化'; exit 1; }
    grep -q '^SMTP_HOST=supabase-mail$' .env && { echo '请先填写真实 SMTP 配置'; exit 1; }
    "${compose[@]}" config --quiet
    "${compose[@]}" up -d --wait db auth
    if [[ ! -e .hub-migrated ]]; then
      docker compose -f docker-compose.yml -f docker-compose.caddy.yml -f cloud.yml exec -T db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -1 -f - < ../schema.sql
      touch .hub-migrated
    fi
    "${compose[@]}" up -d --wait
    ;;
  status) "${compose[@]}" ps ;;
  *) echo 'bash hub.sh init hub.example.com | start | status'; exit 2 ;;
esac
