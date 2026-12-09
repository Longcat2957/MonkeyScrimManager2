#!/usr/bin/env bash
set -euo pipefail

# 태그와 빌드 컨텍스트를 같은 Git 파일 목록에서 만들어 다른 앱이나 로컬 파일이 섞이지 않게 한다.
service=${1:?web, bot 또는 migrate를 지정해 주세요}
files=(Dockerfile .dockerignore .npmrc package.json pnpm-lock.yaml pnpm-workspace.yaml)
case "$service" in
    web) files+=(shared apps/web/{package.json,tsconfig.json,vite.config.ts,src,static,scripts}) ;;
    bot) files+=(shared apps/bot/{package.json,tsconfig.json,src}) ;;
    migrate) files+=(apps/web/{package.json,drizzle.config.ts,drizzle,src/lib/server/db/schema.ts}) ;;
    *) exit 2 ;;
esac
if [[ $# -eq 2 ]]; then
    mkdir "$2"
    git archive HEAD -- "${files[@]}" | tar -x -C "$2"
fi
fingerprint=$(git ls-tree -r -z HEAD -- "${files[@]}" | sha256sum)
printf '%s-%s\n' "$service" "${fingerprint%% *}"
