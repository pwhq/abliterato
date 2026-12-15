import { SOURCE_REPOSITORY } from "./content";
import { DocPage } from "../components/DocPage";

export function TermsPage(): React.JSX.Element {
  return (
    <DocPage>
      <h1>Terms of service</h1>
      <p>
        Paraworks LLC provides the Abliterato website and desktop app. By creating an account or downloading the app,
        you agree to these terms.
      </p>
      <p>Last updated December 14, 2026</p>
      <h2>Your account</h2>
      <p>
        Use an email address or sign-in provider you control. Keep sign-in links to yourself. You can request help with
        your account or ask us to delete it at <a href="mailto:support@paraworks.co">support@paraworks.co</a>.
      </p>
      <p>
        Register for a website account, then sign in to get your download link. Do not impersonate another person, share
        their credentials, or interfere with account or download services. We may restrict website access to address
        misuse or protect the service. Ending a website session does not disable an installed copy.
      </p>
      <h2>Using the app</h2>
      <p>
        You can download and run Abliterato on your computer. You’re responsible for the files you use, the work you
        create, and the actions you approve. Use the app in accordance with applicable law and the rights of others.
      </p>
      <h2>Your files, outputs and connected apps</h2>
      <p>
        You retain the rights you have in material you bring to Abliterato. Running a local model does not transfer
        those rights to Paraworks. Review generated output before relying on it or sharing it. Output may contain errors
        or resemble material owned by someone else. Grant access only to folders and apps you are entitled to use, and
        review proposed changes before approving them.
      </p>
      <h2>Software and model licenses</h2>
      <p>
        <a href={SOURCE_REPOSITORY}>Abliterato’s first-party source code</a> is licensed under the{" "}
        <a href="https://www.gnu.org/licenses/gpl-3.0.html">GNU General Public License, version 3 only</a>. You can use,
        modify and redistribute it, including for a fee, under that license. The website account terms do not limit
        those rights. For an earlier download, see the license supplied with that version. Only Paraworks builds are
        official Abliterato releases. Third-party components and model weights keep their own licenses. The Qwen image
        model downloaded during setup is for non-commercial use under the{" "}
        <a href="https://huggingface.co/Qwen/Qwen-Image-2.1/blob/main/LICENSE">Qwen Research License</a>.
      </p>
      <h2>External services</h2>
      <p>
        The terms of your chosen sign-in provider apply when you use that provider. Hugging Face hosts model files used
        during setup. If you connect an external assistant or share work through another app, that service’s terms apply
        to the information you send there.
      </p>
      <h2>Availability and changes</h2>
      <p>
        Available builds and hardware requirements are listed on the <a href="/#downloads">downloads page</a>. Website
        access and software updates may change or be interrupted. These terms do not limit consumer rights that
        applicable law does not allow you to waive. If we revise the terms, we will publish the new text and date here.
      </p>
      <h2>Privacy and contact</h2>
      <p>
        The <a href="/privacy">Abliterato Privacy Policy</a> explains what the website stores and what stays on your
        computer. The <a href="https://paraworks.co/terms">Paraworks Terms of Use</a> apply when you visit the company
        website or use its business services. For questions about Abliterato, a dispute or a permission request, contact{" "}
        <a href="mailto:support@paraworks.co">support@paraworks.co</a>.
      </p>
    </DocPage>
  );
}
