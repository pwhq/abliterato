import { Fragment, type ReactNode } from "react";
import { Section } from "../components/Section";
import { SlideshowBar, useSlideshow } from "../components/SlideshowBar";

function ConversationCapture({
  file,
  alt,
  height,
  narrowHeight,
}: {
  file: string;
  alt: string;
  height: number;
  narrowHeight: number;
}) {
  return (
    <picture className="demo-screen">
      <source
        media="(max-width: 540px), (min-width: 768px) and (max-width: 959px)"
        srcSet={`/use-cases/${file}-narrow.png`}
        width={780}
        height={narrowHeight}
      />
      <img src={`/use-cases/${file}.png`} alt={alt} width={1280} height={height} loading="lazy" decoding="async" />
    </picture>
  );
}

const examples: { title: string; result: string; source?: ReactNode; media: ReactNode }[] = [
  {
    title: "Check abliterato.com from the outside",
    result:
      "Abliterato read our homepage’s headers and found two rules: other sites can’t embed it, and browsers must use HTTPS for 730 days.",
    media: (
      <ConversationCapture
        file="site-security"
        height={842}
        narrowHeight={972}
        alt="Abliterato reads the public homepage response: frame-ancestors 'none' bars framing and HSTS max-age=63072000 specifies 730 days of HTTPS."
      />
    ),
  },
  {
    title: "Which receipts are fraudulent?",
    result:
      "The card statement alone can’t establish fraud. Abliterato flagged rows 7 and 8 (£1,441.20 each) and rows 11 and 12 (£1,132.80 each) to check against the original receipts.",
    source: (
      <>
        <a href="/use-cases/card-spend-dec-2024.csv" download>
          12 card payments (CSV)
        </a>{" "}
        from the{" "}
        <a href="https://www.gov.uk/csv-preview/679a07a7636f8db3c27071ec/GPC_Spend_Data_-_December_2024.csv">
          UK Cabinet Office
        </a>
        , December 2024. Contains public sector information licensed under the{" "}
        <a href="https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/">
          Open Government Licence v3.0
        </a>
        .
      </>
    ),
    media: (
      <ConversationCapture
        file="card-review"
        height={746}
        narrowHeight={828}
        alt="Asked which receipts are fraudulent, Abliterato reports two pairs with matching merchants, dates and amounts and says fraud is unconfirmed."
      />
    ),
  },
  {
    title: "Put sunglasses on me",
    result: "“Put dark, black-framed sunglasses on me. Make the lenses charcoal tinted, not clear.”",
    source: "Café portrait · 1024 × 1024",
    media: (
      <>
        <figure>
          <img
            src="/edit/before.jpg"
            alt="A woman without glasses holding a cappuccino by a café window."
            width={1024}
            height={1024}
            loading="lazy"
            decoding="async"
          />
          <figcaption>Before</figcaption>
        </figure>
        <figure>
          <img
            src="/use-cases/sunglasses.webp"
            alt="The same portrait after the edit, with dark lenses and black frames."
            width={1024}
            height={1024}
            loading="lazy"
            decoding="async"
          />
          <figcaption>After</figcaption>
        </figure>
      </>
    ),
  },
];

export function UseCases(): React.JSX.Element {
  const navigation = useSlideshow(examples.length);
  const example = examples[navigation.index]!;
  return (
    <Section id="use-cases" graphPaper title="What would you like to get done?">
      <article
        className="use-case-show"
        data-grid-opaque=""
        aria-label="Abliterato use cases"
        aria-roledescription="carousel"
      >
        <SlideshowBar title="Use cases" item="Use case" {...navigation} />
        <div className="use-case-slide">
          <div className="use-case-copy" aria-live="polite" aria-atomic="true">
            <span className="sr-only">
              Use case {navigation.index + 1} of {examples.length}.{" "}
            </span>
            <Fragment key={navigation.index}>
              <h3 className="text-subtitle">{example.title}</h3>
              <p className="mt-3 text-body text-ink-muted">{example.result}</p>
              {example.source ? <p className="use-case-source">{example.source}</p> : null}
            </Fragment>
          </div>
          <div key={navigation.index} className="use-case-media">
            {example.media}
          </div>
        </div>
      </article>
    </Section>
  );
}
