__wisp_nonce=$WISP_MARK_NONCE; unset WISP_MARK_NONCE
if [ -r /etc/profile ]; then . /etc/profile; fi
if [ -r "$HOME/.bash_profile" ]; then
  . "$HOME/.bash_profile"
elif [ -r "$HOME/.bash_login" ]; then
  . "$HOME/.bash_login"
elif [ -r "$HOME/.profile" ]; then
  . "$HOME/.profile"
elif [ -r "$HOME/.bashrc" ]; then
  . "$HOME/.bashrc"
fi

__wisp_cwd() {
  builtin printf '\e]6973;%s;cwd=%s\a' "$__wisp_nonce" "$PWD"
}

__wisp_b64() {
  local LC_ALL=C
  local text=${1:0:1024} out= i len b0 b1 b2 n
  local table=ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/
  len=${#text}
  for ((i = 0; i < len; i += 3)); do
    b1=0
    b2=0
    printf -v b0 '%d' "'${text:i:1}"
    if ((i + 1 < len)); then printf -v b1 '%d' "'${text:i+1:1}"; fi
    if ((i + 2 < len)); then printf -v b2 '%d' "'${text:i+2:1}"; fi
    n=$(( ((b0 & 255) << 16) | ((b1 & 255) << 8) | (b2 & 255) ))
    out+=${table:(n >> 18) & 63:1}${table:(n >> 12) & 63:1}
    if ((i + 1 < len)); then out+=${table:(n >> 6) & 63:1}; fi
    if ((i + 2 < len)); then out+=${table:n & 63:1}; fi
  done
  __wisp_b64_out=$out
}

__wisp_wrap_prompt_command() {
  local flags
  flags=$(declare -p PROMPT_COMMAND 2>/dev/null)
  flags=${flags#declare -}
  flags=${flags%% *}
  case $flags in *x*) export -n PROMPT_COMMAND ;; esac
  case $flags in
    *a*) PROMPT_COMMAND=($1 "${PROMPT_COMMAND[@]}" $2) ;;
    *) PROMPT_COMMAND="${1:+$1$'\n'}${PROMPT_COMMAND:+$PROMPT_COMMAND$'\n'}$2" ;;
  esac
}

if [ -n "$__wisp_nonce" ] && [ -z "$(trap -p DEBUG)" ] && [ -z "${__wisp_hooked-}" ]; then
  __wisp_hooked=1
  __wisp_ready=0
  __wisp_running=0
  __wisp_status=0
  __wisp_hist=

  __wisp_last_entry() {
    local line pattern='^[[:space:]]*([0-9]+)\*?[[:space:]]+(.*)$'
    line=$(HISTTIMEFORMAT= builtin history 1)
    __wisp_entry_number=
    __wisp_entry_text=
    if [[ $line =~ $pattern ]]; then
      __wisp_entry_number=${BASH_REMATCH[1]}
      __wisp_entry_text=${BASH_REMATCH[2]}
    fi
  }

  __wisp_capture() {
    __wisp_status=$?
    __wisp_ready=0
    return $__wisp_status
  }

  __wisp_emit() {
    if [ "$__wisp_running" = 1 ]; then
      builtin printf '\e]6973;%s;D;%s\a' "$__wisp_nonce" "$__wisp_status"
      __wisp_running=0
    fi
    __wisp_cwd
    if [ -z "${__wisp_hist_sent-}" ] && [ -n "${HISTFILE-}" ]; then
      __wisp_hist_sent=1
      __wisp_b64 "$HISTFILE"
      builtin printf '\e]6973;%s;hist=%s\a' "$__wisp_nonce" "$__wisp_b64_out"
    fi
    builtin printf '\e]6973;%s;A\a' "$__wisp_nonce"
    local bmark='\[\e]6973;'$__wisp_nonce';B\a\]'
    PS1=${PS1//"$bmark"/}
    PS1+=$bmark
    __wisp_last_entry
    __wisp_hist=$__wisp_entry_number
    __wisp_ready=1
  }

  __wisp_debug() {
    [ -n "${COMP_LINE-}" ] && return 0
    case $BASH_COMMAND in __wisp_*) return 0 ;; esac
    [ "$__wisp_ready" = 1 ] || return 0
    __wisp_ready=0
    __wisp_running=1
    local text=$BASH_COMMAND
    __wisp_last_entry
    if [ -n "$__wisp_entry_number" ] && [ "$__wisp_entry_number" != "$__wisp_hist" ]; then text=$__wisp_entry_text; fi
    __wisp_b64 "$text"
    builtin printf '\e]6973;%s;cmd=%s\a\e]6973;%s;C\a' "$__wisp_nonce" "$__wisp_b64_out" "$__wisp_nonce"
  }

  __wisp_wrap_prompt_command __wisp_capture __wisp_emit
  trap '__wisp_debug' DEBUG
elif [ -n "$__wisp_nonce" ] && [ -z "${__wisp_hooked-}" ]; then
  __wisp_hooked=1
  builtin printf '\e]6973;%s;declined\a' "$__wisp_nonce"
  __wisp_wrap_prompt_command "" __wisp_cwd
else
  unset __wisp_nonce
  unset -f __wisp_cwd __wisp_b64 __wisp_wrap_prompt_command
fi
