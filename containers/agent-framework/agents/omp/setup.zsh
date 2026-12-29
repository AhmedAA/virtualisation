#!/bin/zsh
set -e

source "$HOME/.oh-my-zsh/custom/plugins/zsh-nvm/zsh-nvm.plugin.zsh"
"$HOME/.cargo/bin/rtk" init -g --agent omp

rm -rf "$HOME/.cache" "$HOME/.npm/_cacache" \
  "$HOME/.cargo/registry" "$HOME/.nvm/.cache" "$HOME/.zsh_history"
find "$HOME" -maxdepth 1 -name '.zcompdump*' -delete
