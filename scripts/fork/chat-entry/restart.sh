#!/bin/zsh
# Fork (docs/fork/FEATURES.md #143): restarts the chat-entry dev instance with a fresh seed, so the next
# chat opens are first opens again. Start the Auth API once first (`bun scripts/dev-services.ts api`), or
# pass `--api http://127.0.0.1:<port>` of a local one that runs, or `--api http://127.0.0.1:9` (refuses at once) once the
# fake account signed in: the app keeps its saved session when the account server cannot be reached.
set -e
cd "$(dirname "$0")/../../.."
pkill -TERM -f "chat-entry/serve.ts" || true
while pgrep -f "chat-entry/serve.ts" > /dev/null; do sleep 1; done
rm -f .openbot-build/chat-entry/state.json .openbot-build/chat-entry/serve.log
nohup bunx tsx scripts/fork/chat-entry/serve.ts "$@" > .openbot-build/chat-entry/serve.log 2>&1 &
for _ in {1..900}; do
  [[ -f .openbot-build/chat-entry/state.json ]] && { echo ready; exit 0; }
  grep -q ERROR .openbot-build/chat-entry/serve.log 2>/dev/null && { tail -5 .openbot-build/chat-entry/serve.log; exit 1; }
  sleep 1
done
echo "timed out"; exit 1
