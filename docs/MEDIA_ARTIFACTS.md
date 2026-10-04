# Media artifacts

An artifact has an id (`mart_...`), organization, job, optional `sourceArtifactId`, media type `image`, MIME type, width, height, byte size, SHA-256 checksum, server-generated storage key, verification state, and expiry.

`media.artifact.inspect` returns that metadata. It does not return the storage key, a provider URL, or credentials.

`media.artifact.get` resolves by artifact id and returns the same metadata plus the byte length. It does not accept a URL.

`media.artifact.verify` reads the stored bytes, recomputes SHA-256, and compares the checksum, size, and dimensions. It does not regenerate the image and it does not write a new object. A mismatch returns `VERIFICATION_FAILED`.

## Ownership

Reads and transforms use the caller's organization. A job, artifact, or connection from another organization is `NOT_FOUND`.

## Lineage and immutability

A transformation writes a new artifact. `sourceArtifactId` points at the input. The source checksum stays the same. A verified artifact's bytes are not replaced in place.

## Formats

PNG, JPEG, and WebP are accepted. SVG and other types return `MEDIA_ARTIFACT_INVALID`. The declared MIME type must match the file header. Header dimensions are checked before decode so a claimed decompression bomb is rejected. The maximum edge is 8192 pixels, the maximum pixel count is 16,777,216, and the maximum file size is 8,000,000 bytes.

Generated and transformed images are re-encoded without copying EXIF or GPS metadata.
