#!/usr/bin/env bash
set -euo pipefail

root=$(git rev-parse --show-toplevel)
ruby -ryaml -e '
    ci, cd = ARGV.map { |file| YAML.safe_load_file(file).fetch("on").fetch("push").fetch("paths-ignore") }
    abort "CI 제외 경로가 CD에서 누락되었습니다." unless (ci - cd).empty?
' "$root"/.github/workflows/{ci,cd}.yml
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
cd "$scratch"
git init --quiet
git config user.name 'CI'
git config user.email 'ci@example.invalid'
mkdir -p .github/workflows docs/web apps/web/.vscode
cp "$root/.github/workflows/ci.yml" .github/workflows/
git add .
git commit --quiet -m 'CI'
tag=$(ruby "$root/deploy/ci-input-tag.rb")
[[ "$tag" =~ ^verified-[0-9a-f]{64}$ ]]

# 여러 정리 커밋 뒤에도 같은 태그를 쓰고, 코드가 섞이면 새 태그를 선택한다.
for path in README.md docs/web/mock.html apps/web/.vscode/settings.json; do
    touch "$path"
    git add -f -- "$path"
    git commit --quiet -m 'chore'
    [[ "$(ruby "$root/deploy/ci-input-tag.rb")" == "$tag" ]]
done
mkdir -p apps/web/src
touch apps/web/src/server.ts docs/deployment.md
git add .
git commit --quiet -m 'chore'
[[ "$(ruby "$root/deploy/ci-input-tag.rb")" != "$tag" ]]
git revert --no-edit HEAD >/dev/null
[[ "$(ruby "$root/deploy/ci-input-tag.rb")" == "$tag" ]]
