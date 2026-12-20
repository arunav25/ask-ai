const KEY_PATTERN = /sk-ant-[A-Za-z0-9_-]+/g

/** Removes known secrets and anything shaped like an Anthropic key. */
export function redactSecrets(s: string, secrets: string[] = []): string {
  let out = s.replace(KEY_PATTERN, '[redacted]')
  for (const secret of secrets) if (secret.length >= 4) out = out.split(secret).join('[redacted]')
  return out
}
