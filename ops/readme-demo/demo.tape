# VHS tape for the README terminal demo. Run it through record.sh, which
# checks what it needs and trims the waits. Every command below is real and
# runs against the local chain that `npm run local` started.

Set Shell "bash"
Set FontFamily "Menlo"
Set FontSize 14
Set Width 920
Set Height 478
Set Padding 18
Set LetterSpacing 0
Set CursorBlink false
Set TypingSpeed 24ms
Set WaitTimeout 90s
# the studio's dark palette (studio/src/styles.css)
Set Theme { "name": "mandate", "background": "#0f1012", "foreground": "#f2f1ec", "cursor": "#fa527f", "selection": "#34353b", "black": "#0f1012", "red": "#f87171", "green": "#34d399", "yellow": "#fbbf24", "blue": "#8a8a92", "magenta": "#fa527f", "cyan": "#34d399", "white": "#f2f1ec", "brightBlack": "#8a8a92", "brightRed": "#f87171", "brightGreen": "#34d399", "brightYellow": "#fbbf24", "brightBlue": "#8a8a92", "brightMagenta": "#fa527f", "brightCyan": "#34d399", "brightWhite": "#ffffff" }

# Title card. It clears before the first command.
Hide
Type "tput civis; clear; cat ops/readme-demo/title.txt; read -rs; tput cnorm; clear" Enter
Sleep 500ms
Show
Sleep 1800ms
Hide
Enter
Type "tmux -L mandate-demo -f ops/readme-demo/tmux.conf attach" Enter
Sleep 1500ms
Show
Sleep 600ms

# Top pane: the agent starts paying the one address it is allowed to pay.
Type "mandated up --mandate 1 --target $MANDATE_SINK \" Enter
Type "--manifest studio/public/record/manifest.json \" Enter
Type "--record studio/public/record --wal /tmp/mandate-local-wal" Enter
Wait+Screen /receipt #3/
Sleep 900ms

# Bottom pane: the owner revokes the mandate.
Ctrl+B
Type "o"
Sleep 400ms
Type "mandated revoke --mandate 1 --yes" Enter
Wait+Screen /record is complete/
Sleep 1500ms

# Anyone can check the record the agent left behind.
Type "watcher verify --file studio/public/record/receipts.jsonl \" Enter
Type "--manifest studio/public/record/manifest.json" Enter
Wait+Screen /match the rulebook/
Sleep 3000ms

Hide
Type "tmux -L mandate-demo kill-server" Enter
Sleep 300ms
