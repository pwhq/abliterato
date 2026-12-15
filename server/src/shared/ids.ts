/** Run folders are `YYYYmmdd-HHMMSS`, with `-2`, `-3`... when two runs start in the same second. */
export const RUN_ID_RE = /^\d{8}-\d{6}(?:-\d{1,3})?$/;

/** An output image name: one path segment, not hidden, PNG. */
export const IMAGE_FILE_RE = /^(?!\.)[^/\\]+\.png$/i;

export const JOB_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isRunId(value: string): boolean {
  return RUN_ID_RE.test(value);
}

export function isImageFile(value: string): boolean {
  return IMAGE_FILE_RE.test(value) && !value.includes("..");
}

export function isJobId(value: string): boolean {
  return JOB_ID_RE.test(value);
}
