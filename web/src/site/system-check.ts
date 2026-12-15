export type System = "windows" | "macos" | "linux";
export type Verdict = "pass" | "fail" | "unknown";
export type Requirement = "OS" | "Processor" | "Memory" | "Graphics" | "Storage";

export interface Client {
  platform: string;
  userAgent: string;
  maxTouchPoints: number;
  /** Chromium only, and never reports more than 8. */
  deviceMemory?: number;
  architecture?: string;
  bitness?: string;
  platformVersion?: string;
}

export interface SystemCheck {
  system: System;
  verdicts: Record<Requirement, Verdict>;
}

function verdict(pass: boolean, fail: boolean): Verdict {
  return pass ? "pass" : fail ? "fail" : "unknown";
}

/**
 * Compares what a browser reports with the minimum requirements. A browser cannot see free disk space, memory
 * above 8 GB or processor features, so those stay unknown instead of passing.
 */
export function checkSystem(client: Client): SystemCheck | undefined {
  const { platform, userAgent, architecture = "", bitness = "" } = client;
  if (/Android|CrOS|iPhone|iPad|iPod/i.test(userAgent) || (/^Mac/.test(platform) && client.maxTouchPoints > 1)) {
    return;
  }
  const memory = verdict(false, client.deviceMemory !== undefined && client.deviceMemory < 8);
  const shared = { Memory: memory, Storage: "unknown" } as const;
  const hintArm = /arm/i.test(architecture);
  const hintX64 = /x86/i.test(architecture) && bitness === "64";

  if (/^Win/.test(platform)) {
    const arm = hintArm || /ARM/i.test(userAgent);
    const x64 = !arm && (hintX64 || /Win64|x64|WOW64/i.test(userAgent));
    const nt = Number(/Windows NT (\d+(?:\.\d+)?)/.exec(userAgent)?.[1]);
    return {
      system: "windows",
      verdicts: {
        ...shared,
        OS: verdict(nt >= 10 && (x64 || arm), nt < 10),
        Processor: verdict(x64, arm),
        Graphics: "pass",
      },
    };
  }
  if (/^Linux/.test(platform)) {
    const described = `${platform} ${userAgent}`;
    const arm = hintArm || /aarch64|arm/i.test(described);
    const x64 = !arm && (hintX64 || /x86_64|amd64/i.test(described));
    const x86 = !arm && !x64 && /i[3-6]86/i.test(described);
    return {
      system: "linux",
      verdicts: {
        ...shared,
        OS: verdict(x64 || /aarch64|arm64/i.test(described), x86),
        Processor: verdict(x64, arm || x86),
        Graphics: "pass",
      },
    };
  }
  if (/^Mac/.test(platform)) {
    const major = Number(client.platformVersion?.split(".")[0]);
    const silicon = verdict(hintArm, /x86/i.test(architecture));
    return {
      system: "macos",
      verdicts: { ...shared, OS: verdict(major >= 14, major < 14), Processor: silicon, Graphics: silicon },
    };
  }
  return;
}
