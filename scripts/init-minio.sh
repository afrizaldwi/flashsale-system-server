#!/bin/sh
set -eu
umask 077
tries=0
until mc alias set local http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null 2>&1; do
    tries=$((tries + 1))
    if [ "$tries" -ge 20 ]; then echo 'MinIO unavailable' >&2; exit 1; fi
    sleep 1
done
validate_label() {
    case "$1" in ''|*[!a-zA-Z0-9-]*) exit 2;; esac
}
upload() {
    expected="$1"
    file="$2"
    key="$3"
    actual="$(sha256sum "$file" | cut -d ' ' -f1)"
    test "$actual" = "$expected"
    if mc stat "local/assets/$key" >/dev/null 2>&1; then
        remote="$(mc cat "local/assets/$key" | sha256sum | cut -d ' ' -f1)"
        test "$remote" = "$actual" || { echo "Refusing to overwrite versioned key $key" >&2; exit 1; }
    else
        case "$key" in
          bundle/*.js) mc cp --attr 'Content-Type=application/javascript;Cache-Control=public,max-age=31536000,immutable' "$file" "local/assets/$key";;
          bundle/*.css) mc cp --attr 'Content-Type=text/css;Cache-Control=public,max-age=31536000,immutable' "$file" "local/assets/$key";;
          *) mc cp "$file" "local/assets/$key";;
        esac
        remote="$(mc cat "local/assets/$key" | sha256sum | cut -d ' ' -f1)"
        test "$remote" = "$actual"
    fi
}
case "${1:-upload}" in
    upload)
        mc mb --ignore-existing local/assets
        mc anonymous set download local/assets
        while read -r hash source key; do
            upload "$hash" "/frontend/$source" "$key"
        done < /asset-manifest.sha256
        ;;
    snapshot)
        label="${2:?Snapshot label required}"
        validate_label "$label"
        dir="/snapshots/$label"
        mkdir "$dir"
        mc mirror local/assets "$dir/files"
        (cd "$dir/files" && find . -type f -exec sha256sum '{}' \; | LC_ALL=C sort) > "$dir/files.sha256"
        test -s "$dir/files.sha256"
        ;;
    restore)
        label="${2:?Snapshot label required}"
        bucket="${3:?Fresh bucket required}"
        validate_label "$label"
        validate_label "$bucket"
        case "$bucket" in recovery-*) ;; *) echo 'Use a fresh recovery-* bucket' >&2; exit 2;; esac
        dir="/snapshots/$label"
        (cd "$dir/files" && sha256sum -c ../files.sha256)
        mc mb "local/$bucket"
        mc mirror "$dir/files" "local/$bucket"
        while read -r hash file; do
            actual="$(mc cat "local/$bucket/${file#./}" | sha256sum | cut -d ' ' -f1)"
            test "$hash" = "$actual"
        done < "$dir/files.sha256"
        ;;
    fixture-version)
        test "${ALLOW_SYNTHETIC_ASSET_VERSION:-}" = 'yes'
        file=/frontend/seed-images/headset.webp
        upload "$(sha256sum "$file" | cut -d ' ' -f1)" "$file" product-images/phone-x-v2.webp
        ;;
    fixture-capacity)
        test "${ALLOW_SYNTHETIC_ASSET_VERSION:-}" = 'yes'
        file=/frontend/seed-images/panci-sage.webp
        hash="$(sha256sum "$file" | cut -d ' ' -f1)"
        for n in $(seq 1 75); do
            upload "$hash" "$file" "product-images/cache-cap-$n.webp"
        done
        ;;
    *) exit 2;;
esac
