require 'yaml'
require 'digest'

# 깨끗한 체크아웃에서 CI 대상 파일의 경로·모드·Git 객체 ID가 같으면 같은 태그를 사용한다.
workflow = YAML.safe_load_file('.github/workflows/ci.yml')
ignored = workflow.fetch('on').fetch('push').fetch('paths-ignore')
pathspecs = ignored.map { |pattern| ":(top,glob,exclude)#{pattern}" }
entries = IO.popen(['git', 'ls-files', '--stage', '-z', '--', '.', *pathspecs], &:read)
abort 'CI 입력 파일을 읽을 수 없습니다.' unless $?.success? && !entries.empty?
puts "verified-#{Digest::SHA256.hexdigest(entries)}"
