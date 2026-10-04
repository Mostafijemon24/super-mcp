# Media verification

Provider success is not job success. A generation is `COMPLETED` only after all of the following:

1. The provider returned artifact bytes, or a URL that passed SSRF checks and host pinning.
2. The header matches PNG, JPEG, or WebP, and the declared MIME type matches those bytes.
3. Dimensions and file size are inside the limits.
4. sharp can decode the image at those dimensions.
5. The bytes were written to the tenant storage key.
6. A SHA-256 checksum was stored and the artifact row was inserted as `VERIFIED`.

If the bytes are invalid, the error is `MEDIA_ARTIFACT_INVALID` and the job is `VERIFICATION_FAILED`. Those bytes are not stored as a verified artifact.

If validation passes and the storage write fails, the error is `MEDIA_STORAGE_FAILED` and the job is not `COMPLETED`.

`media.artifact.verify` repeats the checksum, size, and dimension check against the stored object. A second call returns the same checksum and does not write. A changed object returns `VERIFICATION_FAILED` and leaves the recorded checksum as it was.

Transforms are verified the same way. The new artifact is a new id. The source artifact is read and then checked again so the original checksum is unchanged.
