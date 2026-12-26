import { describe, expect, it } from "vitest";

import { redact } from "../src/redact.js";

describe("redact", () => {
  it("preserves shared children while still marking genuine cycles", () => {
    const shared = { status: "safe" };
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;

    expect(redact({ first: shared, second: shared, cyclic })).toEqual({
      first: { status: "safe" },
      second: { status: "safe" },
      cyclic: { self: "[CIRCULAR]" },
    });
  });

  it("marks a self-referencing array as circular", () => {
    const cyclic: unknown[] = [];
    cyclic.push(cyclic);

    expect(redact(cyclic)).toEqual(["[CIRCULAR]"]);
  });

  it("recursively redacts sensitive keys while preserving safe result data", () => {
    const result = redact({
      title: "safe title",
      cookie: "cookie-value",
      nested: {
        token: "token-value",
        password: "password-value",
        Authorization: "authorization-value",
        apikey: "apikey-value",
        api_key: "api-key-value",
        items: [{ secret: "secret-value", status: "complete" }],
      },
    });
    const text = JSON.stringify(result);

    expect(result).toEqual({
      title: "safe title",
      cookie: "[REDACTED]",
      nested: {
        token: "[REDACTED]",
        password: "[REDACTED]",
        Authorization: "[REDACTED]",
        apikey: "[REDACTED]",
        api_key: "[REDACTED]",
        items: [{ secret: "[REDACTED]", status: "complete" }],
      },
    });
    for (const secret of [
      "cookie-value",
      "token-value",
      "password-value",
      "authorization-value",
      "apikey-value",
      "api-key-value",
      "secret-value",
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it("redacts apikey query credentials embedded in strings", () => {
    const credential = "dcK+OnA=";
    const result = redact({
      log: `request failed: https://ytptube.test/api/logs?apikey=${credential}&limit=5`,
      error: `backend rejected ?apikey=${credential}`,
      nested: [`result URL: /api/tasks?other=1&apikey=${credential}`],
    });
    const text = JSON.stringify(result);

    expect(text).not.toContain(credential);
    expect(text).toContain("apikey=[REDACTED]");
    expect(text).toContain("limit=5");
  });

  it("redacts bare and percent-encoded ytptube API keys", () => {
    const key = `ytp_${"aB3-_".repeat(9).slice(0, 43)}`;

    expect(redact(`rejected ${key} for ytp_session`)).toBe(
      "rejected [REDACTED] for ytp_session",
    );
    expect(redact(`access log: request%3Fapikey%3D${key}%26limit%3D5`)).toBe(
      "access log: request%3Fapikey%3D[REDACTED]%26limit%3D5",
    );
  });

  it("removes HTTP URL userinfo while preserving the URL destination", () => {
    expect(
      redact(
        "request failed for https://worker:password@ytptube.test/api/logs?limit=5#recent",
      ),
    ).toBe("request failed for https://ytptube.test/api/logs?limit=5#recent");
  });

  it.each(["http", "socks4a", "socks5", "socks5h"])(
    "removes userinfo from a %s proxy option",
    (scheme) => {
      expect(redact(`--proxy ${scheme}://u:hunter2@h:1 -f best`)).toBe(
        `--proxy ${scheme}://h:1 -f best`,
      );
    },
  );

  it.each([
    "--password",
    "--video-password",
    "--ap-password",
    "--client-certificate-password",
    "--twofactor",
  ])("redacts %s values in option strings and in text", (option) => {
    for (const value of ["hunter2", '"hunter two"', "'hunter two'"]) {
      for (const separator of [" ", "  ", "=", "\n", "\r\n"]) {
        const text = `--username me ${option}${separator}${value} -f best`;
        const expected = `--username me ${option}${separator}[REDACTED] -f best`;
        expect(redact({ cli: text })).toEqual({ cli: expected });
        expect(redact(`Invalid options '${text}'.`)).toBe(
          `Invalid options '${expected}'.`,
        );
        const serialized = JSON.stringify({ log: text, status: "safe" });
        const serializedExpected = JSON.stringify({
          log: expected,
          status: "safe",
        });
        expect(redact(serialized)).toBe(serializedExpected);
        expect(redact(JSON.stringify(serialized))).toBe(
          JSON.stringify(serializedExpected),
        );
      }
    }
  });

  it.each([
    ["--password= hunter2", "--password= [REDACTED]"],
    ["--password=\nhunter2", "--password=\n[REDACTED]"],
    ["--password: hunter2", "--password: [REDACTED]"],
    ["--password: ab,cd", "--password: [REDACTED]"],
    ["--video-password : hunter2", "--video-password : [REDACTED]"],
    ["--password = hunter2", "--password = [REDACTED]"],
    ["--twofactor = 123456", "--twofactor = [REDACTED]"],
    ["--twofactor: 123456", "--twofactor: [REDACTED]"],
  ])(
    "keeps the value of a spaced or lone-separator password or two-factor option redacted: %s",
    (text, redacted) => {
      expect(redact(text)).toBe(redacted);
      expect(redact({ cli: text })).toEqual({ cli: redacted });
    },
  );

  it.each([
    ['--password ="hunter two"', "--password =[REDACTED]"],
    ["--password :'hunter two'", "--password :[REDACTED]"],
  ])(
    "keeps a quoted value after a spaced assignment separator redacted in text: %s",
    (text, redacted) => {
      expect(redact(text)).toBe(redacted);
    },
  );

  it.each([
    ["--twofactor= --password hunter2", "--twofactor= --password [REDACTED]"],
    [
      "--twofactor:\n--password: hunter2",
      "--twofactor:\n--password: [REDACTED]",
    ],
    [
      "--twofactor=\nAuthorization: Bearer abc.def",
      "--twofactor=\n[REDACTED] [REDACTED]",
    ],
  ])(
    "keeps a later secret redacted after an option without a value: %s",
    (text, redacted) => {
      expect(redact(text)).toBe(redacted);
    },
  );

  it("redacts a password value that follows a dash-led value option", () => {
    expect(redact({ cli: "-I -2 --password hunter2 -f best" })).toEqual({
      cli: "-I -2 --password [REDACTED] -f best",
    });
    expect(redact({ cli: "--playlist-items -2 -p hunter2" })).toEqual({
      cli: "--playlist-items -2 -p [REDACTED]",
    });
  });

  it("redacts a password in a comment line and keeps the options around it", () => {
    expect(
      redact({ cli: "-u me\n# password goes after -p\n-p hunter2" }),
    ).toEqual({ cli: "-u me\n# password goes after -p\n-p [REDACTED]" });
    expect(
      redact({ cli: "# don't edit\n-u me -p hunter2\n# it's needed" }),
    ).toEqual({ cli: "# don't edit\n-u me -p [REDACTED]\n# it's needed" });
    expect(redact({ cli: "# --password hunter2\n-u me" })).toEqual({
      cli: "# --password [REDACTED]\n-u me",
    });
    expect(redact({ cli: "-p\n# note\nhunter2" })).toEqual({
      cli: "-p\n# note\n[REDACTED]",
    });
    expect(redact({ cli: "-u me -p #secret" })).toEqual({
      cli: "-u me -p [REDACTED]",
    });
    expect(redact({ cli: "# needs --password\n-f best" })).toEqual({
      cli: "# needs --password\n-f best",
    });
    const serializedComment = { cli: "# needs --password\n-f best" };
    expect(redact(JSON.stringify(serializedComment))).toBe(
      JSON.stringify(serializedComment),
    );
  });

  it("redacts a password option after a serialized newline escape", () => {
    expect(redact('{"log":"first\\n--password hunter2"}')).toBe(
      '{"log":"first\\n--password [REDACTED]"}',
    );
    expect(redact('{"log":"--password \\n hunter2"}')).toBe(
      '{"log":"--password \\n [REDACTED]"}',
    );
  });

  it.each([
    ["-p hunter2", "-p [REDACTED]"],
    ["-p strong\u00a0suffix", "-p [REDACTED]"],
    ["-phunter2", "-p[REDACTED]"],
    ["-ip 'hunter two'", "-ip [REDACTED]"],
    ["-2 123456", "-2 [REDACTED]"],
    ["-2123456", "-2[REDACTED]"],
    ["--pass hunter2", "--pass [REDACTED]"],
    ["--password -hunter2", "--password [REDACTED]"],
    ["--password=''", "--password=[REDACTED]"],
    [
      "--password= --video-password hunter2",
      "--password= [REDACTED] [REDACTED]",
    ],
    ["--password option", "--password [REDACTED]"],
    [
      "--password --video-password=abc -p hunter2",
      "--password [REDACTED] -p [REDACTED]",
    ],
    ['--password hunter"t w"\\ o', "--password [REDACTED]"],
    ['--password="hunter \\"two\\" x"', "--password=[REDACTED]"],
    ['"--password=hunter two"', "--password=[REDACTED]"],
    ['--password "hunter two', "--password [REDACTED]"],
  ])(
    "redacts %s in option fields and serialized fields",
    (secret, redacted) => {
      // An unterminated quote runs to the end, so only the text before it stays.
      const suffix = secret.endsWith('"hunter two')
        ? ""
        : "\n-P /media -f best";
      const input = { cli: `-u me ${secret}${suffix}`, status: "safe" };
      const expected = { cli: `-u me ${redacted}${suffix}`, status: "safe" };

      expect(redact(input)).toEqual(expected);
      expect(redact({ preset_cli: input.cli })).toEqual({
        preset_cli: expected.cli,
      });
      const once = JSON.stringify(input);
      expect(redact(`item ${once}`)).toBe(`item ${JSON.stringify(expected)}`);
      expect(redact(JSON.stringify(once))).toBe(
        JSON.stringify(JSON.stringify(expected)),
      );
    },
  );

  it("redacts short options in truncated and Python-style serialized fields", () => {
    expect(redact('{"cli":"-f best -p hunter2')).toBe(
      '{"cli":"-f best -p [REDACTED]',
    );
    expect(redact("{'cli': '-p \"hunter two\" -f best', 'id': 1}")).toBe(
      "{'cli': '-p [REDACTED] -f best', 'id': 1}",
    );
  });

  it("redacts the parsed two-factor option", () => {
    expect(redact({ opts: { twofactor: "123456", format: "best" } })).toEqual({
      opts: { twofactor: "[REDACTED]", format: "best" },
    });
  });

  it("leaves safe option strings unchanged", () => {
    const cli =
      "--username me -P /media --paths temp:/tmp -f 'bv[height<=720]+ba' -o \"%(title)s -p 2.%(ext)s\" --video-multistreams --proxy socks5://h:1 -I -2 -u me --ppa \"-preset fast\" -o '-preview-%(title)s.%(ext)s' -f best";

    expect(redact({ cli })).toEqual({ cli });
    expect(redact(JSON.stringify({ cli }))).toBe(JSON.stringify({ cli }));
  });

  it.each([
    "The password must be long; reset your password today",
    "mkdir -p /media/videos && head -2 list.txt",
    "Countdown -2 and -p explained",
    "This video is protected by a password, use the --video-password option",
    "Use --username and --password, --netrc-cmd, or --netrc",
    "403 errors without --video-password or session cookie",
    "use the --video-password  option",
    "Use the --password flag to sign in.",
    "Missing value for --password\n",
    '{"log":"Missing value for --password\\n","status":"safe"}',
    '{"log":"Missing value for --twofactor:","status":"safe"}',
  ])("leaves safe text unchanged: %s", (text) => {
    expect(redact({ title: text })).toEqual({ title: text });
  });

  it("redacts serialized authentication and API key headers without removing safe text", () => {
    const secrets = [
      "basic-secret",
      "proxy-secret",
      "api-key-secret",
      "cookie-secret",
    ];
    const result = redact([
      `response headers: {"Authorization":"Basic ${secrets[0]}","status":"ok"}`,
      `Proxy-Authorization: Bearer ${secrets[1]}\nretry permitted`,
      `X-API-Key='${secrets[2]}' operation=inspect`,
      `{"Cookie":"session=${secrets[3]}","result":"complete"}`,
    ]);
    const text = JSON.stringify(result);

    for (const secret of secrets) expect(text).not.toContain(secret);
    expect(text).toContain("status");
    expect(text).toContain("retry permitted");
    expect(text).toContain("operation=inspect");
    expect(text).toContain("complete");
  });

  it("redacts escaped serialized authorization while preserving surrounding text", () => {
    expect(redact('response {\\"Authorization\\":\\"Basic secret\\"}')).toBe(
      'response {\\"Authorization\\":\\"[REDACTED]\\"}',
    );
  });

  it.each([
    [
      "Authorization",
      'Digest username=\\"alice\\", response=\\"authorization-secret\\"',
    ],
    ["X-API-Key", 'key-id=\\"safe-id\\", secret=\\"api-key-secret\\"'],
    ["Cookie", 'session=\\"cookie-secret\\"; theme=light'],
  ])("redacts escape-aware serialized %s values", (header, credential) => {
    const result = redact(
      `before {"${header}":"${credential}","status":"safe"} after`,
    );
    const text = String(result);

    expect(text).not.toContain(credential);
    expect(text).not.toMatch(
      /authorization-secret|api-key-secret|cookie-secret/,
    );
    expect(text).toContain('"status":"safe"');
    expect(text).toContain("before");
    expect(text).toContain("after");
  });

  it("redacts an escaped-JSON-like header containing escaped quotes", () => {
    const result = String(
      redact(
        'before {\\"Authorization\\":\\"Digest username=\\\\\\"alice\\\\\\", response=\\\\\\"escaped-secret\\\\\\"\\",\\"status\\":\\"safe\\"} after',
      ),
    );

    expect(result).not.toContain("escaped-secret");
    expect(result).toContain('\\"status\\":\\"safe\\"');
    expect(result).toContain("before");
    expect(result).toContain("after");
  });

  it.each([
    [
      '{"Authorization":"Basic unterminated-secret',
      '{"Authorization":"[REDACTED]',
    ],
    [
      '{"Proxy-Authorization":"Bearer unterminated-secret',
      '{"Proxy-Authorization":"[REDACTED]',
    ],
    ['{"X-API-Key":"unterminated-secret', '{"X-API-Key":"[REDACTED]'],
    ['{"Cookie":"session=unterminated-secret', '{"Cookie":"[REDACTED]'],
    [
      '{\\"Authorization\\":\\"Basic unterminated-secret',
      '{\\"Authorization\\":\\"[REDACTED]',
    ],
  ])(
    "redacts an unterminated serialized header through the end",
    (diagnostic, expected) => {
      expect(redact(diagnostic)).toBe(expected);
    },
  );

  it("redacts a terminated backslash-rich serialized secret", () => {
    const credential = `secret-value${"\\\\".repeat(2_000)}`;

    expect(redact(`prefix {"token":"${credential}","status":"safe"}`)).toBe(
      'prefix {"token":"[REDACTED]","status":"safe"}',
    );
  });

  it("redacts authorization credentials for schemes other than Basic and Bearer", () => {
    expect(redact("Authorization: Digest secret\nrequest failed")).toBe(
      "Authorization: [REDACTED]\nrequest failed",
    );
  });

  it.each([
    [
      "request failed with Authorization: Bearer bearer-secret",
      "request failed with Authorization: [REDACTED]",
      "bearer-secret",
    ],
    [
      'proxy rejected Proxy-Authorization: Digest username="proxy-user", response="proxy-secret"',
      "proxy rejected Proxy-Authorization: [REDACTED]",
      "proxy-secret",
    ],
    [
      "--password=demo,Proxy-Authorization: Bearer dummyToken",
      "--password=[REDACTED] [REDACTED]",
      "dummyToken",
    ],
    [
      "--password=demo,token: dummyToken",
      "--password=[REDACTED] [REDACTED]",
      "dummyToken",
    ],
    [
      'credentials="demoUser:demoPass; Cookie: sid=1"',
      "credentials=[REDACTED]",
      "demoPass",
    ],
  ])(
    "redacts inline plaintext authorization headers",
    (diagnostic, expected, credential) => {
      const result = String(redact(diagnostic));

      expect(result).toBe(expected);
      expect(result).not.toContain(credential);
    },
  );

  it.each([
    [
      "Authorization",
      'Digest username="alice", realm="private area", nonce="n,once", response="credential-secret"',
    ],
    [
      "Authorization",
      'Digest username="alice smith", response="credential with spaces"',
    ],
    [
      "Proxy-Authorization",
      'Digest username="proxy-user", realm="proxy, realm", response="proxy-secret"',
    ],
  ])("redacts the complete plaintext %s value", (header, credential) => {
    const result = String(
      redact(`${header}: ${credential}\nfollowing line remains`),
    );

    expect(result).toBe(`${header}: [REDACTED]\nfollowing line remains`);
    expect(result).not.toContain(credential);
    for (const value of credential.match(/"([^"]*)"/g) ?? []) {
      expect(result).not.toContain(value.slice(1, -1));
    }
  });

  it("redacts equals-delimited cookie diagnostics", () => {
    expect(redact("Cookie=session=secret\nrequest failed")).toBe(
      "Cookie=[REDACTED]\nrequest failed",
    );
  });

  it("redacts plural cookies in string field and query forms", () => {
    expect(
      redact("worker failed: cookies=private-cookie retry permitted"),
    ).toBe("worker failed: cookies=[REDACTED] retry permitted");
    expect(redact('{"cookies":"private-cookie","status":"safe"}')).toBe(
      '{"cookies":"[REDACTED]","status":"safe"}',
    );
    expect(
      redact('{\\"cookies\\":\\"private-cookie\\",\\"status\\":\\"safe\\"}'),
    ).toBe('{\\"cookies\\":\\"[REDACTED]\\",\\"status\\":\\"safe\\"}');
    expect(redact("/api/tasks?cookies=private-cookie&limit=5")).toBe(
      "/api/tasks?cookies=[REDACTED]&limit=5",
    );
    expect(redact({ cookies: "private-cookie", status: "safe" })).toEqual({
      cookies: "[REDACTED]",
      status: "safe",
    });
  });

  it.each([
    ["password", "password-secret"],
    ["token", "token-secret"],
    ["access_token", "access-token-secret"],
    ["refresh_token", "refresh-token-secret"],
    ["secret", "generic-secret"],
    ["credential", "single-credential-secret"],
    ["credentials", "plural-credentials-secret"],
    ["auth", "auth-secret"],
    ["basic_auth", "basic-auth-secret"],
  ])(
    "redacts %s assignments and serialized values in strings",
    (key, credential) => {
      const result = redact([
        `worker failed: ${key}=${credential} retry permitted`,
        `backend response: {"${key}":"${credential}","status":"denied"}`,
        `escaped response: {\\"${key}\\":\\"${credential}\\"} complete`,
        `request URL: /api/logs?offset=0&${key}=${credential}&limit=5`,
      ]);
      const text = JSON.stringify(result);

      expect(text).not.toContain(credential);
      expect(text).toContain("retry permitted");
      expect(text).toContain("status");
      expect(text).toContain("complete");
      expect(text).toContain("limit=5");
    },
  );

  it("redacts credential aliases as structured keys while preserving safe fields", () => {
    expect(
      redact({
        credential: "one",
        credentials: { username: "worker", password: "two" },
        auth: "three",
        basic_auth: "four",
        status: "safe",
      }),
    ).toEqual({
      credential: "[REDACTED]",
      credentials: "[REDACTED]",
      auth: "[REDACTED]",
      basic_auth: "[REDACTED]",
      status: "safe",
    });
  });
});
