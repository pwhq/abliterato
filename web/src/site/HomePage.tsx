import { DownloadBand } from "./DownloadBand";
import { Faq } from "./Faq";
import { ForAgents } from "./ForAgents";
import { Hero } from "./Hero";
import { HowItWorks } from "./HowItWorks";
import { Requirements } from "./Requirements";
import { UseCases } from "./UseCases";
import { Layout } from "../components/Layout";

export function HomePage({ sourceRepository }: { sourceRepository?: string }): React.JSX.Element {
  return (
    <Layout>
      <Hero sourceRepository={sourceRepository} />
      <UseCases />
      <ForAgents />
      <HowItWorks />
      <Faq />
      <Requirements />
      <DownloadBand />
    </Layout>
  );
}
