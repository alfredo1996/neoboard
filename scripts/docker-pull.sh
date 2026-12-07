# Sourced by ci.yml's E2E and unit jobs. One registry blip must not fail a job
# (#1922, #2587): each pull gets three tries, 10 s then 20 s apart.
# scripts/__tests__/ci-image-pull.test.mjs runs this function.
pull() {
  for i in 1 2 3; do
    docker pull "$1" && return 0
    echo "::warning::docker pull $1 failed (try $i of 3)"
    if [ "$i" -lt 3 ]; then sleep $((i * 10)); fi
  done
  echo "::error::docker pull $1 failed three times"
  return 1
}
