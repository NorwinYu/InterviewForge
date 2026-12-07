#!/usr/bin/env bash
# 重建仓库：旧仓库必须已删除（gh repo delete 需要 delete_repo scope，由用户授权）。
#
# 用法：scripts/recreate-repo.sh
set -euo pipefail

# 账号从 gh 取，不写死 handle：仓库里不出现个人账号名。
REPO="${1:-$(gh api user --jq .login)/InterviewForge}"
DESC="Local-first, fully traceable AI interview studio — real Agent Kernel, hybrid retrieval, provenance down to the call. React 19 + Hono + SQLite."
HOME_PAGE=""
TOPICS="agent,ai,hono,interview,llm,local-first,onnx,provenance,rag,react,sqlite,typescript"

cd "$(dirname "$0")/.."

echo "==> 推送前确认：历史里没有语料"
if git rev-list --all --objects | grep -q "fundamentals-corpus"; then
  echo "拒绝执行：历史里仍存在 fundamentals-corpus.mjs" >&2
  exit 1
fi

echo "==> 创建仓库 $REPO"
HOME_PAGE="https://$(echo "$REPO" | tr '[:upper:]' '[:lower:]').github.io/InterviewForge/"
gh repo create "$REPO" --public --description "$DESC" --homepage "$HOME_PAGE" >/dev/null

echo "==> 推送全部分支与标签"
git remote set-url origin "https://github.com/${REPO}.git"
git push -u origin main
git push --tags

echo "==> 设置 topics"
IFS=',' read -ra TOPIC_ARR <<< "$TOPICS"
TOPIC_FLAGS=()
for t in "${TOPIC_ARR[@]}"; do TOPIC_FLAGS+=(-f "names[]=$t"); done
gh api --method PUT "repos/${REPO}/topics" -H "Accept: application/vnd.github+json" \
  "${TOPIC_FLAGS[@]}" >/dev/null 2>&1 || echo "  (topics 设置失败，可在网页补)"

echo "==> 启用 Pages（workflow 构建）"
gh api --method POST "repos/${REPO}/pages" -f build_type=workflow >/dev/null 2>&1 \
  || gh api --method PUT "repos/${REPO}/pages" -f build_type=workflow >/dev/null 2>&1 \
  || echo "  (Pages 需在 Actions 里手动 Enable，跑一次 pages.yml 即可)"

echo "==> 创建 v0.6.0 release"
git tag -f v0.6.0 >/dev/null 2>&1 || true
git push -f origin v0.6.0 >/dev/null 2>&1 || true
gh release create v0.6.0 --title "v0.6.0" \
  --notes "首个公开版本：本地优先、全链路可溯源的 AI 面试工作台。详见 CHANGELOG。" >/dev/null 2>&1 \
  || echo "  (release 已存在或创建失败，可在网页补)"

echo
echo "完成。验证："
echo "  gh repo view $REPO --json name,visibility"
echo "  curl -s -o /dev/null -w '%{http_code}\\n' https://github.com/${REPO}/blob/1425bda/scripts/fundamentals-corpus.mjs   # 应为 404"
