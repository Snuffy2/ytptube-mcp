const SECRET_KEY_NAME = String.raw`(?:password|token|access[_-]?token|refresh[_-]?token|secret|api[ _-]?key|cookies|credentials?|auth|basic[_-]?auth)`;
const SENSITIVE_KEY =
  /(?:cookie|password|token|secret|authorization|api[ _-]?key|credentials?|^twofactor$|^auth$|^basic[_-]?auth$)/i;
const APIKEY_QUERY = /([?&]apikey=)[^&#\s"'<>]*/gi;
// yt-dlp proxies may also use the SOCKS schemes.
const URL_USERINFO = /(\b(?:https?|socks(?:4a?|5h?)?):\/\/)[^/?#\s"'<>]+@/gi;
const ESCAPED_SERIALIZED_SECRET = new RegExp(
  `((\\\\["'])${SECRET_KEY_NAME}\\2\\s*:\\s*(\\\\["']))(?:\\\\\\\\[^]|(?!\\3)[^\\\\])*(\\3)`,
  "gi",
);
const SERIALIZED_SECRET = new RegExp(
  `((["'])${SECRET_KEY_NAME}\\2\\s*:\\s*(["']))(?:\\\\[^]|(?!\\3)[^\\\\])*(\\3)`,
  "gi",
);
const SECRET_ASSIGNMENT = new RegExp(
  `(\\b${SECRET_KEY_NAME}\\b\\s*[:=]\\s*)(?!\\[REDACTED\\])(?:"[^"]*"|'[^']*'|[^\\s,;&#"'<>}\\]]+)`,
  "gi",
);
const ESCAPED_SERIALIZED_HEADER_START =
  /((\\["'])(?:authorization|proxy-authorization|x-api-key|set-cookie|cookie)\2\s*:\s*(\\["']))/gi;
const SERIALIZED_HEADER_START =
  /((["'])(?:authorization|proxy-authorization|x-api-key|set-cookie|cookie)\2\s*:\s*(["']))/gi;
const AUTHORIZATION_HEADER =
  /(\b(?:proxy-authorization|authorization)\s*[:=]\s*)[^\r\n]*/gi;
const API_KEY_HEADER = /(\bx-api-key\s*[:=]\s*(?:["'])?)[^\s,"'<>}\]]+/gi;
// YTPTube API keys and WebSocket tickets are `ytp_` plus a 43-character token.
const YTPTUBE_KEY = /ytp_[A-Za-z0-9_-]{32,}/g;
const COOKIE_HEADER = /(\b(?:set-cookie|cookie)\s*[:=]\s*)[^\r\n]*/gi;

// yt-dlp's password and two-factor options in arbitrary text such as logs. The
// header rules run before the attached form ("--password=ab,cd"), so a header label
// ("Proxy-Authorization:") is redacted before the attached value can consume it. The
// attached form hides more of its value than SECRET_ASSIGNMENT. The spaced form runs
// after the assignment and header rules, so it cannot take a label they need
// ("password:", "Authorization:") as its value.
const CLI_SECRET_NAME = String.raw`--(?:(?:video-|ap-|client-certificate-)?password|twofactor)`;
const CLI_SECRET_OPTION = String.raw`(?:(?<![\w-])|(?<=\\[nrt]))${CLI_SECRET_NAME}`;
// A quote that closes a JSON string does not open a value.
const CLI_VALUE = String.raw`(?!(?<!\\)"\s*(?:[,}\]]|$))(?!\[REDACTED\])(?:(\\*["'])(?:[^]*?(?<!\\)\2|[^\r\n]*))?(?:\\+(?!["'\\])|[^\s"'\\])*`;
const CLI_SECRET_ATTACHED = new RegExp(
  String.raw`(${CLI_SECRET_OPTION}=)(?!\s|$)${CLI_VALUE}`,
  "g",
);
// In JSON text an escape such as "\n" stands for whitespace. Whitespace alone does not
// introduce a value before prose ("use the --video-password option") or before the
// next line's option.
const CLI_WHITESPACE = String.raw`(?:\s|\\+[nrt])`;
const CLI_SECRET_SPACED = new RegExp(
  String.raw`(${CLI_SECRET_OPTION}(?:${CLI_WHITESPACE}*[:=]\s*(?!\s|$)|${CLI_WHITESPACE}+(?!${CLI_WHITESPACE}|$|(?:and|or|flags?|options?)[.,;]?(?:${CLI_WHITESPACE}|$)|[:=])(?!(?<=(?:[\n\r]|\\+[nr])[^\S\n]*)-)))(?!${CLI_SECRET_NAME}(?![\w-]))${CLI_VALUE}`,
  "g",
);

// Fields holding a yt-dlp option string: `cli`, `preset_cli`, and similar.
const CLI_KEY = /(?:^|_)cli$/i;
const SERIALIZED_CLI =
  /((?<!\\)(\\*)(["'])(?:\w+_)?cli\2\3\s*:\s*\2(["']))([^]*?)((?<!\\)\2\4|$)/gi;
// One shell word, which may join quoted and unquoted parts. ytptube drops lines
// whose first non-space character is "#" before it splits the string, so such a
// comment line is matched whole: its marker is kept and the rest is redacted as
// a string of its own, leaving the option state of the surrounding lines alone.
const SHELL_WORD =
  /(?<![^\n])([^\S\n]*#(?:[^\S\n]|#)*)([^\n]*)|(?:"(?:\\[^]|[^"\\])*(?:"|$)|'[^']*(?:'|$)|\\(?:[^]|$)|[^ \t\r\n"'\\])+/g;
// yt-dlp accepts unambiguous prefixes of long options, and a short option may
// follow bundled switches and be joined to its value (`-ip<value>`). A long
// option counts only when its name ends the word or is followed by "=".
const CLI_SECRET_LONG =
  /^--(?:pas|tw|video-p|ap-p|client-certificate-p)[a-z]*(?:=|$)/;
const CLI_SECRET_SHORT = /^(-[hUi46nFqsgejJvwcxk]*[p2])/;
// Options whose argument may itself start with "-", such as "-I -2" or
// "--ppa '-preset fast'". The following word is that argument, not an option.
const ARGUMENT_OPTION =
  /^(?:-I|-o|--output|--(?:playlist-(?:items|start|end)|ppa|postprocessor-args|downloader-args|external-downloader-args))$/;

function redactCli(value: string): string {
  let valueExpected = false;
  let argumentFollows = false;
  return value.replace(SHELL_WORD, (word, comment?: string, body?: string) => {
    if (comment !== undefined) return comment + redactCli(body ?? "");
    const bare = word.replace(/["'\\]/g, "");
    if (valueExpected) {
      // A lone separator keeps the value pending: "--password = hunter2".
      if (word === ":" || word === "=") return word;
      // A complete secret option cannot be the value: redact it and keep the value
      // pending. An option with an attached value is the value and ends the pending one.
      valueExpected =
        (CLI_SECRET_LONG.exec(bare) ?? CLI_SECRET_SHORT.exec(bare))?.[0] ===
        bare;
      return "[REDACTED]";
    }
    if (argumentFollows) {
      argumentFollows = false;
      return word;
    }
    if (ARGUMENT_OPTION.test(bare)) {
      argumentFollows = true;
      return word;
    }
    const option = (CLI_SECRET_LONG.exec(bare) ??
      CLI_SECRET_SHORT.exec(bare))?.[0];
    if (option === undefined) return word;
    if (option === bare) {
      // "--password=" takes the next word only when its "=" ends the raw word;
      // "--password=''" is an explicit empty value.
      if (!bare.endsWith("=") || word.endsWith("=")) {
        valueExpected = true;
        return word;
      }
    }
    return `${option}[REDACTED]`;
  });
}

function redactSerializedCli(
  match: string,
  start: string,
  escapes: string,
  _keyQuote: string,
  _valueQuote: string,
  content: string,
  end: string,
): string {
  // Each JSON encoding turns n backslashes before a quote into 2n + 1.
  const levels = Math.log2(escapes.length + 1) + 1;
  try {
    let decoded = content;
    for (let level = 0; level < levels; level += 1)
      decoded = JSON.parse(`"${decoded}"`) as string;
    let encoded = redactCli(decoded);
    if (encoded === decoded) return match;
    for (let level = 0; level < levels; level += 1)
      encoded = JSON.stringify(encoded).slice(1, -1);
    return `${start}${encoded}${end}`;
  } catch {
    // Truncated JSON or a Python repr: treat the text as unescaped options.
    return `${start}${redactCli(content)}${end}`;
  }
}

function redactSerializedHeaders(
  value: string,
  startPattern: RegExp,
  escaped: boolean,
): string {
  let output = value;
  startPattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = startPattern.exec(output)) !== null) {
    const quote = match[3]?.at(-1);
    if (quote === undefined) continue;
    let end = startPattern.lastIndex;
    while (end < output.length) {
      if (output[end] === "\\") {
        let slashCount = 1;
        while (output[end + slashCount] === "\\") slashCount += 1;
        if (output[end + slashCount] === quote) {
          if (escaped && slashCount === 1) break;
          end += slashCount + 1;
          continue;
        }
        end += slashCount;
        continue;
      }
      if (!escaped && output[end] === quote) break;
      end += 1;
    }
    if (end >= output.length) {
      output = `${output.slice(0, startPattern.lastIndex)}[REDACTED]`;
      break;
    }
    const delimiterLength = escaped ? 2 : 1;
    output = `${output.slice(0, startPattern.lastIndex)}[REDACTED]${output.slice(end, end + delimiterLength)}${output.slice(end + delimiterLength)}`;
    startPattern.lastIndex += "[REDACTED]".length + delimiterLength;
  }
  return output;
}

function redactString(value: string): string {
  const serializedHeadersRedacted = redactSerializedHeaders(
    redactSerializedHeaders(
      value.replace(SERIALIZED_CLI, redactSerializedCli),
      ESCAPED_SERIALIZED_HEADER_START,
      true,
    ),
    SERIALIZED_HEADER_START,
    false,
  );
  return serializedHeadersRedacted
    .replace(URL_USERINFO, "$1")
    .replace(APIKEY_QUERY, "$1[REDACTED]")
    .replace(ESCAPED_SERIALIZED_SECRET, "$1[REDACTED]$4")
    .replace(SERIALIZED_SECRET, "$1[REDACTED]$4")
    .replace(AUTHORIZATION_HEADER, "$1[REDACTED]")
    .replace(API_KEY_HEADER, "$1[REDACTED]")
    .replace(COOKIE_HEADER, "$1[REDACTED]")
    .replace(CLI_SECRET_ATTACHED, "$1[REDACTED]")
    .replace(SECRET_ASSIGNMENT, "$1[REDACTED]")
    .replace(CLI_SECRET_SPACED, "$1[REDACTED]")
    .replace(YTPTUBE_KEY, "[REDACTED]");
}

export function redact(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === "string") return redactString(value);
  if (value !== null && typeof value === "object") {
    if (seen.has(value)) return "[CIRCULAR]";
    seen.add(value);
    try {
      if (Array.isArray(value)) return value.map((item) => redact(item, seen));
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          SENSITIVE_KEY.test(key)
            ? "[REDACTED]"
            : redact(
                CLI_KEY.test(key) && typeof item === "string"
                  ? redactCli(item)
                  : item,
                seen,
              ),
        ]),
      );
    } finally {
      seen.delete(value);
    }
  }
  return value;
}
