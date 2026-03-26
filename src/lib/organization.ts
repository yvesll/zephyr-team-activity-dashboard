function normalizeOrganizationValue(value: string | null | undefined) {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

export function inferOrganizationFromIdentity(login: string, name?: string | null) {
  const haystack = `${login} ${name ?? ""}`.toLowerCase();

  if (haystack.includes("nxp")) {
    return "NXP Semiconductor";
  }

  return null;
}

export function resolveOrganization(options: {
  explicit?: string | null | undefined;
  login: string;
  name?: string | null;
}) {
  return normalizeOrganizationValue(options.explicit) ?? inferOrganizationFromIdentity(options.login, options.name);
}
