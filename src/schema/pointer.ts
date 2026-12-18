// JSON Pointer (RFC 6901) segment escaping

/** escapes a key for a JSON pointer segment: "~" → "~0", "/" → "~1" */
export const escapeKey = (key: string): string =>
  key.indexOf("~") < 0 && key.indexOf("/") < 0 ? key : key.replace(/~/g, "~0").replace(/\//g, "~1")

/** unescapes a segment; returns undefined for an invalid escape ("~" not followed by 0 or 1) */
export const unescapeKey = (segment: string): string | undefined =>
  segment.indexOf("~") < 0 ? segment
    : /~(?![01])/.test(segment) ? undefined : segment.replace(/~1/g, "/").replace(/~0/g, "~")
