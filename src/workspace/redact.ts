/** `scheme://<userinfo>@host` becomes `scheme://***@host` — applied to everything git says before it is surfaced or logged. */
export function redactUserinfo(text: string): string {
  return text.replace(/([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^/\s@]*@/g, "$1***@");
}
