#!/usr/bin/env bash
# Commit + push d'un etat (data/*.json, builds/...) avec retries et resolution de conflit.
#
# Usage : scripts/commit-state.sh "message de commit" chemin1 [chemin2 ...]
#
# - fichiers : ajoutes avec -f (meme s'ils sont ignores)
# - dossiers : ajoutes avec -A (suppressions incluses, .gitignore respecte)
# - conflit au rebase : echec ferme, sans reset ni reapplication d'un dossier
#   potentiellement perime qui ecraserait des fichiers ajoutes a distance
# - JSON : ignore les changements purement metadonnees (scrapedAt, updatedAt...)
#
# Env : COMMIT_MAX_ATTEMPTS (8).
#      COMMIT_STATE_CONFLICT=local : conflit sur un JSON du périmètre → contenu local.
#      COMMIT_STATE_LOCAL_PATHS : liste (retours ligne, virgules ou espaces) de
#        snapshots générés explicitement déclarés par l'appelant, y compris non
#        JSON (ex. data/*.md), qui peuvent aussi être résolus en faveur du run
#        courant. Hors liste, un conflit non JSON reste fail-closed.
set -euo pipefail

MSG="${1:?message de commit requis}"
shift
[ "$#" -gt 0 ] || { echo "commit-state: aucun chemin"; exit 0; }

REQUESTED=("$@")

# Garde-fou : ce script pousse sur origin/$COMMIT_BRANCH (main par défaut).
# Hors GitHub Actions (poste de dev, conteneur de test, lancement manuel d'un
# watcher), un run sans réseau Discord produit un état dégradé qui écraserait
# l'état de production. Le push n'est donc autorisé que dans Actions, ou sur
# demande explicite (COMMIT_STATE_ALLOW_LOCAL=1).
if [ "${GITHUB_ACTIONS:-}" != "true" ] && [ "${COMMIT_STATE_ALLOW_LOCAL:-}" != "1" ]; then
  echo "commit-state: hors GitHub Actions — aucun commit ni push (COMMIT_STATE_ALLOW_LOCAL=1 pour forcer) — $MSG"
  exit 0
fi

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || {
  echo "commit-state: impossible de trouver la racine du dépôt git" >&2
  exit 1
}
cd "$REPO_ROOT"

for p in "$@"; do
  case "$p" in
    '') echo "commit-state: chemin vide" >&2; exit 1 ;;
    /*) echo "commit-state: chemin absolu interdit: $p" >&2; exit 1 ;;
  esac
  case "/$p/" in
    */../*) echo "commit-state: chemin sortant du dépôt interdit: $p" >&2; exit 1 ;;
  esac
done

# Toute l'opération travaille sur un index privé basé sur HEAD. L'index réel
# de l'utilisateur (y compris ses entrées staged) n'est jamais touché.
TEMP_INDEX="$(mktemp "${TMPDIR:-/tmp}/commit-state-index.XXXXXX")" || {
  echo "commit-state: impossible de créer un index temporaire" >&2
  exit 1
}
trap 'rm -f -- "$TEMP_INDEX"' EXIT
export GIT_INDEX_FILE="$TEMP_INDEX"
if ! git read-tree HEAD; then
  echo "commit-state: impossible d'initialiser l'index temporaire depuis HEAD" >&2
  exit 1
fi

MAX="${COMMIT_MAX_ATTEMPTS:-8}"
# Conflit au rebase sur un fichier d'état généré par ce run : "local" conserve
# le contenu produit ici (snapshot complet, régénéré aux runs suivants) au lieu
# d'échouer. Toute autre situation reste fail-closed.
CONFLICT_MODE="${COMMIT_STATE_CONFLICT:-fail}"
# Snapshots générés explicitement déclarés par l'appelant (workflow) : ils sont
# réécrits en entier à chaque run, donc le contenu produit ici est au moins
# aussi frais que celui déjà poussé. Cette liste est volontairement opt-in :
# sans elle, un conflit non JSON reste un échec fermé.
LOCAL_ALLOWED="${COMMIT_STATE_LOCAL_PATHS:-}"
BRANCH="${COMMIT_BRANCH:-main}"
RECOVERY_PATCH="${COMMIT_RECOVERY_PATCH:-${RUNNER_TEMP:-${TMPDIR:-/tmp}}/commit-state-recovery.patch}"


# Le chemin appartient-il au périmètre demandé (fichier exact ou sous-dossier) ?
in_scope() {
  local candidate="$1" spec
  candidate="${candidate#./}"
  for spec in "${REQUESTED[@]}"; do
    # Un périmètre dossier peut être écrit « data » ou « data/ » (les appels
    # existants utilisent les deux). Sans normalisation, « data//* » ne
    # matcherait jamais « data/x.json » et tout conflit deviendrait fail-closed.
    spec="${spec#./}"
    while [ "${#spec}" -gt 1 ] && [ "${spec%/}" != "$spec" ]; do
      spec="${spec%/}"
    done
    if [ "$candidate" = "$spec" ]; then
      return 0
    fi
    case "$candidate" in
      "$spec"/*) return 0 ;;
    esac
  done
  return 1
}

# Un chemin en conflit est « généré par ce run » s'il fait partie du périmètre
# demandé et que c'est un fichier JSON d'état (jamais un binaire, jamais un
# chemin hors périmètre).
is_generated_json() {
  case "$1" in
    *.json) ;;
    *) return 1 ;;
  esac
  in_scope "$1"
}

# Snapshot texte (markdown, CSV…) explicitement déclaré par le workflow via
# COMMIT_STATE_LOCAL_PATHS. Toujours soumis au périmètre : un chemin hors
# périmètre ne peut jamais être résolu localement.
is_declared_local_path() {
  in_scope "$1" || return 1
  [ -n "$LOCAL_ALLOWED" ] || return 1
  printf '%s\n' "$LOCAL_ALLOWED" \
    | tr ',;' '\n\n' \
    | sed 's/^[[:space:]]*//; s/[[:space:]]*$//' \
    | grep -Fxq -- "$1"
}

# Résout chaque conflit en gardant le contenu local (commit rejoué sur origin).
# refuse_resolution=1 si un seul chemin sort du périmètre JSON attendu.
resolve_conflicts_keep_local() {
  local paths="$1" p
  [ "$CONFLICT_MODE" = "local" ] || return 1
  [ -n "$paths" ] || return 1
  while IFS= read -r p; do
    [ -n "$p" ] || continue
    if ! is_generated_json "$p" && ! is_declared_local_path "$p"; then
      return 1
    fi
  done <<<"$paths"
  while IFS= read -r p; do
    [ -n "$p" ] || continue
    if ! git checkout --theirs -- "$p" 2>/dev/null; then
      return 1
    fi
    if ! git add -- "$p"; then
      return 1
    fi
    echo "commit-state: conflit résolu avec le contenu local: $p"
  done <<<"$paths"
  return 0
}

git config user.name >/dev/null 2>&1 || git config user.name "github-actions[bot]"
git config user.email >/dev/null 2>&1 || git config user.email "github-actions[bot]@users.noreply.github.com"

stage() {
  for p in "$@"; do
    local pathspec=":(literal)$p"
    if [ -d "$p" ]; then
      git add -A -- "$pathspec"
    elif [ -e "$p" ] || [ -L "$p" ]; then
      git add -f -A -- "$pathspec"
    elif git ls-files --error-unmatch -- "$pathspec" >/dev/null 2>&1; then
      git add -A -- "$pathspec"
    else
      echo "commit-state: chemin inexistant et non suivi: $p" >&2
      return 1
    fi
  done
}

# Drop staged JSON files whose only changes are ephemeral timestamps.
# Exit 0 if anything meaningful remains staged, 1 if nothing useful left.
prune_timestamp_only() {
  python3 - <<'PY'
import json, subprocess, sys
from pathlib import Path

EPHEMERAL = {
    "scrapedAt",
    "updatedAt",
    "fetchedAt",
    "lastRunAt",
    "last_run_at",
    "timestamp",
    "ts",
    "runId",
    "run_id",
    "generatedAt",
    "checkedAt",
}

def strip(obj):
    if isinstance(obj, dict):
        return {k: strip(v) for k, v in obj.items() if k not in EPHEMERAL}
    if isinstance(obj, list):
        return [strip(x) for x in obj]
    return obj

def load(text):
    try:
        return strip(json.loads(text))
    except Exception:
        return None

def head_blob(path):
    try:
        return subprocess.check_output(
            ["git", "show", f"HEAD:{path}"], stderr=subprocess.DEVNULL
        ).decode("utf-8", "replace")
    except Exception:
        return None

def meaningful(path: str) -> bool:
    p = Path(path)
    if not p.is_file() or p.suffix.lower() != ".json":
        return True
    new_text = p.read_text(encoding="utf-8", errors="replace")
    old_text = head_blob(path)
    if old_text is None:
        return True
    a, b = load(old_text), load(new_text)
    if a is None or b is None:
        return True
    return a != b

staged = subprocess.check_output(
    ["git", "diff", "--cached", "--name-only", "-z"],
    stderr=subprocess.DEVNULL,
).decode("utf-8", "replace").split("\0")
staged = [s for s in staged if s]

kept = 0
for path in staged:
    if meaningful(path):
        kept += 1
        continue
    subprocess.run(
        ["git", "checkout", "HEAD", "--", path],
        check=False,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    print(f"commit-state: ignore timestamp-only {path}")

sys.exit(0 if kept else 1)
PY
}

stage "$@"
if git diff --cached --quiet; then
  echo "commit-state: aucun changement"
  exit 0
fi

if ! prune_timestamp_only; then
  echo "commit-state: uniquement des timestamps — pas de commit"
  exit 0
fi

if git diff --cached --quiet; then
  echo "commit-state: aucun changement utile"
  exit 0
fi

git commit -q -m "$MSG"
LOCAL_COMMIT="$(git rev-parse HEAD)"

# `git rebase --autostash` réapplique les modifications locales hors périmètre
# (fichiers d'état d'AUTRES trackers en cours d'écriture). Si origin a modifié
# ces mêmes fichiers, la réapplication échoue en conflit : git laisse des
# marqueurs <<<<<<< dans les JSON du répertoire de travail (lus ensuite par
# les trackers → état corrompu) et garde le stash. On restaure alors le
# contenu local exact de chaque fichier stashé : il appartient au run en
# cours, qui le committera lui-même.
STASH_COUNT_BEFORE="$(git stash list 2>/dev/null | wc -l | tr -d ' ')"
recover_autostash() {
  local now files f
  now="$(git stash list 2>/dev/null | wc -l | tr -d ' ')"
  [ "$now" -gt "$STASH_COUNT_BEFORE" ] || return 0
  files="$(git diff --name-only 'stash@{0}^1' 'stash@{0}' 2>/dev/null || true)"
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    git checkout 'stash@{0}' -- "$f" 2>/dev/null || true
  done <<< "$files"
  git stash drop -q 'stash@{0}' 2>/dev/null || true
  echo "::warning::commit-state: modifications locales hors périmètre en conflit avec origin — contenu local restauré: $(printf '%s' "$files" | tr '\n' ' ')"
}

save_recovery_patch() {
  local commit="${1:-$LOCAL_COMMIT}"
  local tmp="${RECOVERY_PATCH}.tmp.$$"
  local worktree_patch="${RECOVERY_PATCH}.worktree"
  local worktree_tmp="${worktree_patch}.tmp.$$"
  mkdir -p "$(dirname "$RECOVERY_PATCH")"
  if git format-patch -1 --stdout "$commit" > "$tmp"; then
    mv -f -- "$tmp" "$RECOVERY_PATCH"
    echo "commit-state: patch local sauvegardé pour récupération: $RECOVERY_PATCH"
  else
    rm -f -- "$tmp"
    echo "::warning::commit-state: impossible de créer le patch de récupération"
    return 1
  fi
  if git diff --quiet HEAD --; then
    rm -f -- "$worktree_patch" "$worktree_tmp"
  elif git diff HEAD --binary > "$worktree_tmp"; then
    mv -f -- "$worktree_tmp" "$worktree_patch"
    echo "commit-state: changements non commités sauvegardés: $worktree_patch"
  else
    rm -f -- "$worktree_tmp"
    echo "::warning::commit-state: impossible de créer le patch des changements non commités"
    return 1
  fi
}

# Certains producteurs font une dernière écriture atomique après le premier
# git add/commit. Reprend jusqu'à trois fois les changements du périmètre
# demandé avant le rebase afin de ne pas laisser l'état data/ unstaged.
for _settle_attempt in 1 2 3; do
  stage "$@"
  if git diff --cached --quiet; then
    break
  fi
  if ! prune_timestamp_only || git diff --cached --quiet; then
    break
  fi
  git commit -q --amend --no-edit
  LOCAL_COMMIT="$(git rev-parse HEAD)"
done

pending_target_changes="$(git diff --name-only -- "$@")"
if [ -n "$pending_target_changes" ]; then
  save_recovery_patch "$LOCAL_COMMIT" || true
  echo "::error::commit-state: changements non indexés persistants dans les chemins demandés"
  printf '%s\n' "$pending_target_changes"
  exit 1
fi

# Le fetch peut échouer transitoirement (réseau du runner) : sans ce retry,
# `set -e` tuait le script avant même de sauvegarder le patch de récupération.
fetch_remote() {
  local attempt
  for attempt in 1 2 3; do
    if git fetch -q origin "$BRANCH"; then
      return 0
    fi
    sleep $(( attempt * 2 ))
  done
  return 1
}

for i in $(seq 1 "$MAX"); do
  if ! fetch_remote; then
    save_recovery_patch "$LOCAL_COMMIT" || true
    echo "::error::commit-state: fetch de origin/$BRANCH impossible (réseau ?); aucun push effectué"
    echo "commit-state: état local conservé dans le patch de récupération: $RECOVERY_PATCH"
    exit 1
  fi
  REMOTE_HEAD="$(git rev-parse --verify FETCH_HEAD)"
  if rebase_output="$(git rebase --autostash "$REMOTE_HEAD" 2>&1)"; then
    recover_autostash
    LOCAL_COMMIT="$(git rev-parse HEAD)"
    if git push -q origin "HEAD:$BRANCH"; then
      echo "commit-state: push OK (tentative $i) — $MSG"
      exit 0
    fi
  else
    conflict_paths="$(git diff --name-only --diff-filter=U 2>/dev/null || true)"
    if resolve_conflicts_keep_local "$conflict_paths"; then
      save_recovery_patch "$LOCAL_COMMIT" || true
      if GIT_EDITOR=true git -c core.editor=true rebase --continue; then
        recover_autostash
        LOCAL_COMMIT="$(git rev-parse HEAD)"
        if git push -q origin "HEAD:$BRANCH"; then
          echo "::warning::commit-state: conflit d'état résolu en faveur du run courant — $MSG"
          exit 0
        fi
        sleep $(( i * 2 ))
        continue
      fi
      git rebase --abort 2>/dev/null || true
      save_recovery_patch "$LOCAL_COMMIT" || true
      echo "::error::commit-state: reprise du rebase impossible après résolution (${conflict_paths:-inconnu})"
      exit 1
    fi
    git rebase --abort 2>/dev/null || true
    save_recovery_patch "$LOCAL_COMMIT" || true
    echo "::error::commit-state: rebase impossible sur origin/$BRANCH ($REMOTE_HEAD); aucun reset ni ecrasement distant effectue"
    if [ -n "$conflict_paths" ]; then
      echo "commit-state: chemins en conflit:"
      printf '%s\n' "$conflict_paths"
    else
      echo "commit-state: détail git rebase: ${rebase_output:-aucun détail fourni}"
    fi
    echo "commit-state: le runner est éphémère; récupérer le patch avant de relancer le producteur"
    exit 1
  fi
  sleep $(( i * 2 ))
done

save_recovery_patch "$LOCAL_COMMIT" || true
echo "::error::commit-state: push impossible apres $MAX tentatives — $MSG"
exit 1
