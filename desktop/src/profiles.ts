import { invoke } from "@tauri-apps/api/core";
export type Profile = {
  distro: string;
  user: string;
  cwd: string;
  clean: boolean;
};
export type Config = { current?: string; items?: Profile[] };
export type Distribution = { name: string; running: boolean };
export const installed = () => invoke<Distribution[]>("wsl_list");
function name(v: unknown) {
  return (
    typeof v === "string" &&
    v.length <= 128 &&
    !/^-|[\p{C}]/u.test(v) &&
    v === v.trim()
  );
}
export function validProfile(p: Profile) {
  return (
    !!p &&
    name(p.distro) &&
    name(p.user) &&
    typeof p.clean === "boolean" &&
    typeof p.cwd === "string" &&
    /^(~$|~?\/)/.test(p.cwd) &&
    !/[\p{C}]/u.test(p.cwd)
  );
}
export function validConfig(raw: string) {
  try {
    const c = JSON.parse(raw);
    return (
      !!c &&
      typeof c === "object" &&
      !Array.isArray(c) &&
      name(c.current ?? "") &&
      Array.isArray(c.items ?? []) &&
      (c.items ?? []).every(validProfile)
    );
  } catch {
    return false;
  }
}
export function profile(
  p: { wsl: string; cwd: string },
  distro?: string,
): Profile {
  const c: Config = JSON.parse(p.wsl);
  const d = distro ?? c.current ?? "";
  return {
    ...(c.items?.find((x) => x.distro === d) ?? {
      distro: d,
      cwd: p.cwd,
      user: "",
      clean: false,
    }),
  };
}
export function describe(p?: Profile) {
  return (
    (p?.distro || "系统默认") +
    " · " +
    (p?.user || "默认用户") +
    (p?.clean ? " · 跳过 .bashrc" : "")
  );
}
