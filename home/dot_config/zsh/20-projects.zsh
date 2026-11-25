# Быстрый вход в проекты: cd в папку и Claude. Файл общий для мака и сервера — пути разные, ветвление по ОС здесь,
# а не шаблоном chezmoi: так файл остаётся ссылкой в репо и правится на месте.
# Claude Code с модом чистки промпта: ~/.claude/cc — ссылка chezmoi на dotfiles/claude/cc, на маке и на сервере.
# Функция, а не алиас: алиас не виден функциям ниже — zsh разбирает блок if целиком.
ccm() { CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1 command claude --model haiku --plugin-dir ~/.claude/cc "$@"; }
# Codex-запуск: профиль CCS ccx, облачные коннекторы claude.ai отключены — в них нет смысла при другом провайдере.
alias ccx='ENABLE_CLAUDEAI_MCP_SERVERS=false ccs ccx --target claude'
alias ccmx='ENABLE_CLAUDEAI_MCP_SERVERS=false CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1 ccs ccx --target claude --plugin-dir "$HOME/.claude/cc"'
# Голос (Deepgram + OpenAI Decisions) без чистки набранного руками (cc не грузим) (плагин gv: ~/.claude/gv — ссылка chezmoi на dotfiles/claude/gv).
ccg() {
  CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1 \
  BUN_OPTIONS="${BUN_OPTIONS:+$BUN_OPTIONS }--preload=$HOME/.claude/gv/preload.mjs" \
    command claude --plugin-dir ~/.claude/gv "$@"
}

if [[ $OSTYPE == darwin* ]]; then
  # zd — вход в urtblw на dev; zd sufler — в подпапку проекта.
  zd() {
    if (( $# > 1 )); then
      print -u2 'Использование: zd [папка]'
      return 2
    fi
    local target="wc/urtblw${1:+/$1}"
    local cmd="cd -- ${(q)target} && exec zsh -l"
    ssh -t dev "zsh -c ${(q)cmd}"
  }
  # zn — вход на dnk; zn sufler — в подпапку домашней папки.
  zn() {
    if (( $# > 1 )); then
      print -u2 'Использование: zn [папка]'
      return 2
    fi
    local target=".${1:+/$1}"
    local cmd="cd -- ${(q)target} && exec zsh -l"
    ssh -t dnk "zsh -c ${(q)cmd}"
  }
  dnk() { cd ~/Documents/store/dnk && ccm "$@"; }
  klali() { cd ~/Documents/store/klali && ccm "$@"; }
  wde() { cd ~/Documents/store/WDE && ccm "$@"; }
  sufler() { cd ~/Documents/store/sufler && ccm "$@"; }
  # то же на dev; ccm там алиас, поэтому zsh -i. Аргументы экранируются дважды: для ssh и для zsh -c
  sWDE() {
    local cmd="cd wc/urtblw/WDE && ccm ${(j: :)${(q)@}}"
    ssh -t dev "zsh -ic ${(q)cmd}"
  }
else
  # сервер: проекты — клоны в домашней папке
  sufler() { cd ~/sufler && ccm "$@"; }
  siphon() { cd ~/tools/siphon && ccm "$@"; }
fi
