# На Mac и dev оба алиаса используют профиль CCS ccx; облачные коннекторы claude.ai отключены только в этих запусках.
alias ccx='ENABLE_CLAUDEAI_MCP_SERVERS=false ccs ccx --target claude'
alias ccmx='ENABLE_CLAUDEAI_MCP_SERVERS=false CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1 ccs ccx --target claude --plugin-dir "$HOME/.claude/cc"'
