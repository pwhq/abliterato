import { useEffect, useState } from "react";
import { checkSystem, type Client, type Requirement, type SystemCheck, type Verdict } from "./system-check";
import { Section } from "../components/Section";

const marks: Record<Verdict, { label: string; path: string }> = {
  pass: { label: "Meets the minimum", path: "m3.5 8.5 3 3 6-7" },
  fail: { label: "Below the minimum", path: "m4 4 8 8m0-8-8 8" },
  unknown: { label: "Your browser can’t check this", path: "M4.5 8h7" },
};

/** Reads what the browser reports about this computer. Nothing is sent anywhere. */
function useSystemCheck(): SystemCheck | undefined {
  const [check, setCheck] = useState<SystemCheck>();
  useEffect(() => {
    let current = true;
    const client: Client = navigator as Navigator & { deviceMemory?: number };
    const base = {
      platform: client.platform,
      userAgent: client.userAgent,
      maxTouchPoints: client.maxTouchPoints,
      deviceMemory: client.deviceMemory,
    };
    setCheck(checkSystem(base));
    const hints = (
      navigator as Navigator & {
        userAgentData?: { getHighEntropyValues?: (keys: string[]) => Promise<Partial<Client>> };
      }
    ).userAgentData;
    void hints
      ?.getHighEntropyValues?.(["architecture", "bitness", "platformVersion"])
      .then(({ architecture, bitness, platformVersion }) => {
        if (current) {
          setCheck(checkSystem({ ...base, architecture, bitness, platformVersion }));
        }
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, []);
  return check;
}

const x64 = {
  processor: "x64 with AVX2 and FMA",
  graphics: "No dedicated GPU required",
  disk: "20 GB available space",
  model: "About 13 GB",
};

const systems = [
  { name: "Windows", icon: "windows", os: "Windows 10 or later (64-bit)", ...x64 },
  {
    name: "macOS",
    icon: "macos",
    os: "macOS 14 Sonoma or later",
    processor: "Apple silicon (M1 or later)",
    graphics: "Integrated Apple GPU (Metal)",
    disk: "45 GB available space",
    model: "About 35 GB",
  },
  { name: "Linux", icon: "linux", os: "64-bit Linux desktop with GTK and NSS", ...x64 },
];

export function Requirements(): React.JSX.Element {
  const check = useSystemCheck();
  return (
    <Section
      id="requirements"
      graphPaper
      title="System requirements"
      lede={
        <>
          You need internet access and a valid login to download the app and models. After setup, your agent runs
          offline.{" "}
          <a href="#downloads" className="text-accent underline underline-offset-4">
            See available downloads
          </a>
          .
        </>
      }
    >
      <ul className="requirements-grid" data-grid-opaque="">
        {systems.map((system) => {
          const verdicts = system.icon === check?.system ? check.verdicts : undefined;
          return (
            <li key={system.icon} data-current={verdicts ? "" : undefined}>
              <div className="requirements-platform">
                <img src={`/platform-icons/${system.icon}.svg`} alt="" width={26} height={26} />
                <h3>{system.name}</h3>
                {verdicts && <span>Your computer</span>}
              </div>
              <div className="requirements-specs">
                <h4>Minimum</h4>
                <dl>
                  {[
                    ["OS", system.os],
                    ["Processor", system.processor],
                    ["Memory", "16 GB RAM"],
                    ["Graphics", system.graphics],
                    ["Storage", system.disk],
                    ["Model download", system.model],
                  ].map(([label, value]) => {
                    const result = verdicts?.[label as Requirement];
                    return (
                      <div key={label} data-verdict={result}>
                        <dt>
                          {result && (
                            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
                              <path d={marks[result].path} fill="none" stroke="currentColor" strokeWidth="1.75" />
                            </svg>
                          )}
                          {label}:
                        </dt>{" "}
                        <dd>
                          {value}
                          {result && <span className="sr-only"> ({marks[result].label})</span>}
                        </dd>
                      </div>
                    );
                  })}
                </dl>
                <h4>Recommended</h4>
                <p>32 GB RAM or more</p>
              </div>
            </li>
          );
        })}
      </ul>
      {check && (
        <p className="requirements-note">
          Checked against what your browser reports, without sending anything. A dash marks what it can’t see, such as
          free disk space or memory above 8 GB. Processor features such as AVX2 aren’t checked.
        </p>
      )}
    </Section>
  );
}
