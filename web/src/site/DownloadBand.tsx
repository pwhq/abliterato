import { PlatformDownload } from "../components/DownloadButton";

export function DownloadBand(): React.JSX.Element {
  return (
    <section id="downloads" className="download-band ruled-band" aria-labelledby="download-title" data-reveal="">
      <div>
        <h2 id="download-title" className="text-title">
          Get Abliterato
        </h2>
        <p>Choose the download for your operating system and processor.</p>
      </div>
      <PlatformDownload className="max-w-full [&>a]:shrink" />
    </section>
  );
}
