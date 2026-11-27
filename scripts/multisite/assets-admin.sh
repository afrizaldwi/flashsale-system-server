#!/bin/sh
set -eu
umask 077

ORIGINS="${MINIO_ORIGINS:-minio-j minio-s}"
validate_label() {
    case "$1" in ''|*[!a-zA-Z0-9-]*) exit 2;; esac
}

wait_origin() {
    alias_name="$1"
    host="$2"
    tries=0
    until mc alias set "$alias_name" "http://${host}:9000" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null 2>&1; do
        tries=$((tries + 1))
        if [ "$tries" -ge 30 ]; then echo "MinIO origin $host unavailable" >&2; exit 1; fi
        sleep 1
    done
}

upload_to_alias() {
    alias_name="$1"
    expected="$2"
    file="$3"
    key="$4"
    actual="$(sha256sum "$file" | cut -d ' ' -f1)"
    test "$actual" = "$expected"
    if mc stat "${alias_name}/assets/${key}" >/dev/null 2>&1; then
        remote="$(mc cat "${alias_name}/assets/${key}" | sha256sum | cut -d ' ' -f1)"
        test "$remote" = "$actual" || { echo "Refusing to overwrite immutable versioned key $key on $alias_name" >&2; exit 1; }
    else
        case "$key" in
          bundle/*.js) mc cp --attr 'Content-Type=application/javascript;Cache-Control=public,max-age=31536000,immutable' "$file" "${alias_name}/assets/${key}";;
          bundle/*.css) mc cp --attr 'Content-Type=text/css;Cache-Control=public,max-age=31536000,immutable' "$file" "${alias_name}/assets/${key}";;
          *) mc cp "$file" "${alias_name}/assets/${key}";;
        esac
        remote="$(mc cat "${alias_name}/assets/${key}" | sha256sum | cut -d ' ' -f1)"
        test "$remote" = "$actual"
    fi
}

case "${1:-upload}" in
    upload)
        for origin in $ORIGINS; do
            wait_origin "$origin" "$origin"
            mc mb --ignore-existing "${origin}/assets"
            mc anonymous set download "${origin}/assets"
        done
        while read -r hash source key; do
            for origin in $ORIGINS; do
                upload_to_alias "$origin" "$hash" "/frontend/$source" "$key"
            done
        done < /asset-manifest.sha256
        echo "Dual-site verified upload complete for origins: $ORIGINS"
        ;;
    snapshot)
        label="${2:?Snapshot label required}"
        source_origin="${3:-minio-j}"
        validate_label "$label"
        wait_origin "$source_origin" "$source_origin"
        dir="/snapshots/$label"
        mkdir -p "$dir"
        mc mirror "${source_origin}/assets" "$dir/files"
        (cd "$dir/files" && find . -type f -exec sha256sum '{}' \; | LC_ALL=C sort) > "$dir/files.sha256"
        test -s "$dir/files.sha256"
        echo "Snapshot $label verified from $source_origin"
        ;;
    restore)
        label="${2:?Snapshot label required}"
        bucket="${3:-assets}"
        target_origins="${4:-$ORIGINS}"
        validate_label "$label"
        validate_label "$bucket"
        dir="/snapshots/$label"
        (cd "$dir/files" && sha256sum -c ../files.sha256)
        for origin in $target_origins; do
            wait_origin "$origin" "$origin"
            mc mb --ignore-existing "${origin}/${bucket}"
            mc anonymous set download "${origin}/${bucket}"
            mc mirror "$dir/files" "${origin}/${bucket}"
            while read -r hash file; do
                actual="$(mc cat "${origin}/${bucket}/${file#./}" | sha256sum | cut -d ' ' -f1)"
                test "$hash" = "$actual"
            done < "$dir/files.sha256"
        done
        echo "Restored snapshot $label to [$target_origins]/$bucket"
        ;;
    fixture-version)
        test "${ALLOW_SYNTHETIC_ASSET_VERSION:-}" = 'yes'
        file=/frontend/seed-images/headset.webp
        hash="$(sha256sum "$file" | cut -d ' ' -f1)"
        for origin in $ORIGINS; do
            wait_origin "$origin" "$origin"
            upload_to_alias "$origin" "$hash" "$file" product-images/phone-x-v2.webp
        done
        ;;
    fixture-capacity)
        test "${ALLOW_SYNTHETIC_ASSET_VERSION:-}" = 'yes'
        file=/frontend/seed-images/panci-sage.webp
        hash="$(sha256sum "$file" | cut -d ' ' -f1)"
        for origin in $ORIGINS; do
            wait_origin "$origin" "$origin"
            for n in $(seq 1 75); do
                upload_to_alias "$origin" "$hash" "$file" "product-images/cache-cap-$n.webp"
            done
        done
        ;;
    *) exit 2;;
esac
