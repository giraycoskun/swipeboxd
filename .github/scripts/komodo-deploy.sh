#!/usr/bin/env bash
set -euo pipefail

target=$1
app=${GITHUB_REPOSITORY##*/}
stack=$app-$target
sha=$(git rev-parse HEAD)
[[ "$sha" == "$GITHUB_SHA" && "$sha" =~ ^[0-9a-f]{40}$ ]]
: "${KOMODO_URL:?}" "${KOMODO_API_KEY:?}" "${KOMODO_API_SECRET:?}"
[[ "$KOMODO_URL" == https://* ]]

summary() {
  printf '| Environment | Commit | Version | Status |\n| --- | --- | --- | --- |\n| %s | `%s` | `%s` | %s |\n' \
    "$target" "$sha" "$version" "$status" >> "$GITHUB_STEP_SUMMARY"
}
version=$GITHUB_REF_NAME
status=Failed
trap summary EXIT

komodo() {
  local endpoint=$1 type=$2 params=$3
  jq -cn --arg type "$type" --argjson params "$params" '{$type,$params}' |
    curl --fail --silent --show-error --connect-timeout 10 --max-time 60 \
      -H 'Content-Type: application/json' \
      -H "X-Api-Key: $KOMODO_API_KEY" -H "X-Api-Secret: $KOMODO_API_SECRET" \
      --data-binary @- "${KOMODO_URL%/}/$endpoint"
}

execute() {
  local update id deadline
  update=$(komodo execute "$1" "$2")
  id=$(jq -er '._id["$oid"] | select(test("^[a-f0-9]{24}$"))' <<< "$update")
  echo "Komodo $1 update $id" >&2
  deadline=$((SECONDS + 1800))
  while [[ $(jq -r '.status' <<< "$update") != Complete ]]; do
    if (( SECONDS >= deadline )); then
      echo "Timed out waiting for $1 update $id." >&2
      return 1
    fi
    sleep 5
    update=$(komodo read GetUpdate "$(jq -cn --arg id "$id" '{$id}')")
  done
  if ! jq -e '.success == true' <<< "$update" >/dev/null; then
    echo "$1 failed. See Komodo update $id." >&2
    return 1
  fi
  printf '%s\n' "$update"
}

tag_resource() {
  local kind=$1 selector=$2
  local current catalog names wanted missing name tags id
  current=$(komodo read "Get$kind" "$selector")
  catalog=$(komodo read ListTags '{}')
  names=$(jq -cn --arg target "$target" --arg commit "commit-$sha" \
    --arg version "release-$version" '
      [$target, "github", $commit] + if $target == "prod" then [$version] else [] end
    ')
  missing=$(jq -r --argjson names "$names" '$names - map(.name) | .[]' <<< "$catalog")
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    komodo write CreateTag "$(jq -cn --arg name "$name" '{$name}')" >/dev/null ||
      komodo read GetTag "$(jq -cn --arg tag "$name" '{$tag}')" >/dev/null
  done <<< "$missing"
  catalog=$(komodo read ListTags '{}')
  wanted=$(jq -ce --argjson names "$names" '
    [ .[] | select(.name as $name | $names | index($name)) | ._id["$oid"] ]
    | select(length == ($names | length))
  ' <<< "$catalog")
  # Keep operator tags and replace the labels that identify the deployed revision.
  tags=$(jq -cn --argjson catalog "$catalog" --argjson current "$(jq -c '.tags // []' <<< "$current")" \
    --argjson wanted "$wanted" '
      ($catalog | map(select(.name | test("^(commit-[0-9a-f]{40}|release-v[0-9].*)$")) | ._id["$oid"])) as $managed
      | (($current - $managed) + $wanted | unique)
    ')
  id=$(jq -er '._id["$oid"]' <<< "$current")
  komodo write UpdateResourceMeta "$(jq -cn --arg type "$kind" --arg id "$id" \
    --argjson tags "$tags" '{target:{$type,$id},$tags}')" >/dev/null
  komodo read "Get$kind" "$selector" |
    jq -e --argjson wanted "$wanted" '($wanted - (.tags // [])) == []' >/dev/null
}

is_current_dev() {
  local head
  head=$(git ls-remote --exit-code origin refs/heads/dev) || return 2
  if [[ ${head%%$'\t'*} != "$sha" ]]; then
    status=Superseded
    echo 'A newer dev commit is already on GitHub.'
    return 1
  fi
}

matches_commit() {
  [[ "$1" =~ ^[a-f0-9]{7,40}$ && "$sha" == "$1"* ]]
}

case "$target" in
  dev) branch=dev; version=$sha; auto_pull=false ;;
  prod) branch=main; auto_pull=true ;;
  *) exit 2 ;;
esac
selector=$(jq -cn --arg stack "$stack" '{$stack}')
resource=$(komodo read GetStack "$selector")
jq -e --arg repo "$GITHUB_REPOSITORY" --arg branch "$branch" \
  --arg path "compose.$target.yaml" --argjson pull "$auto_pull" '
    .config | .server_id != "" and .auto_pull == $pull and .run_build == false
    and .auto_update == false and .poll_for_updates == false and .webhook_enabled == false
    and .repo == $repo and .branch == $branch and .files_on_host == false and .file_paths == [$path]
  ' <<< "$resource" >/dev/null

if [[ "$target" == dev ]]; then
  is_current_dev || { [[ "$status" == Superseded ]] && exit 0; exit 1; }
  build=$(jq -cn --arg build "$stack" '{$build}')
  build_config=$(komodo read GetBuild "$build")
  jq -e --arg repo "$GITHUB_REPOSITORY" '
    .config | .repo == $repo and .branch == "dev" and .files_on_host == false
    and .image_tag == "dev" and .include_commit_tag == true and .webhook_enabled == false
    and (.image_registry | length) == 0
  ' <<< "$build_config" >/dev/null
  komodo write UpdateBuild "$(jq -cn --arg id "$stack" --arg commit "$sha" '{$id,config:{$commit}}')" >/dev/null
  result=$(execute RunBuild "$build")
  built_hash=$(jq -er '.commit_hash | strings' <<< "$result")
  matches_commit "$built_hash"
  image="$stack:$built_hash-dev"
  is_current_dev || { [[ "$status" == Superseded ]] && exit 0; exit 1; }
else
  [[ "${IMAGE_DIGEST:-}" =~ ^sha256:[0-9a-f]{64}$ ]]
  image="ghcr.io/${GITHUB_REPOSITORY}:$GITHUB_REF_NAME@$IMAGE_DIGEST"
fi

environment=$(jq -r '.config.environment // ""' <<< "$resource" |
  sed -E '/^[[:space:]]*(export[[:space:]]+)?IMAGE_(REF|TAG)[[:space:]]*=/d')
environment+=${environment:+$'\n'}
environment+="IMAGE_REF=$image"$'\n'"IMAGE_TAG=$version"
komodo write UpdateStack "$(jq -cn --arg id "$stack" --arg commit "$sha" \
  --arg environment "$environment" '{$id,config:{$commit,$environment}}')" >/dev/null
execute DeployStack "$selector" >/dev/null

deployed_hash=$(komodo read GetStack "$selector" | jq -er '.info.deployed_hash | strings')
matches_commit "$deployed_hash"
inspect=$(jq -cn --arg stack "$stack" --arg service "$app" '{$stack,$service}')
for attempt in {1..36}; do
  if container=$(komodo read InspectStackContainer "$inspect" 2>/dev/null) &&
    jq -e --arg image "$image" '.Config.Image == $image and
      .State.Running == true and .State.Health.Status == "healthy"' <<< "$container" >/dev/null; then
    status='Healthy (Komodo tag update failed)'
    printf "\nImage: `%s`\n\n" "$image" >> "$GITHUB_STEP_SUMMARY"
    tag_resource Stack "$selector"
    if [[ "$target" == dev ]]; then
      tag_resource Build "$build"
    fi
    status=Healthy
    exit 0
  fi
  sleep 5
done
echo "$stack did not report a healthy container running $image." >&2
exit 1
