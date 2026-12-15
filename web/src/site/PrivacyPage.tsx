import { DocPage } from "../components/DocPage";

export function PrivacyPage(): React.JSX.Element {
  return (
    <DocPage>
      <h1>Privacy policy</h1>
      <p>Last updated December 10, 2026</p>
      <h2>Summary</h2>
      <p>
        Paraworks LLC operates abliterato.com. You sign in on the website to download Abliterato. The installed app runs
        its models on your computer and does not send us your conversations, photos or finished pictures.
      </p>

      <h2>Your download account</h2>
      <p>
        For email sign-in, we receive the address you enter and send a one-time link through Resend. For Google or
        Discord sign-in, the provider shares an account identifier, your email and its verification status, and may
        share a display name and profile image. We use those details to identify your account and authorize the
        download. We do not receive your provider password. Discord sign-in does not add a bot or request access to
        servers, messages or roles.
      </p>
      <p>
        We store account, provider and session records in the website database. A first-party cookie keeps you signed
        in. We also use short-lived verification and sign-in state to confirm that you control the address or provider
        account. Sign out from the <a href="/sign-in">account page</a> to end your current session.
      </p>

      <h2>Downloads and website visits</h2>
      <p>
        Our hosting and file-delivery provider, Vercel, receives the IP address, requested file, time and browser
        information needed to serve a page or archive. Technical logs and sign-in rate limits help us diagnose errors
        and prevent misuse. The download counter stores a single total, separately from account records. It does not
        keep a list of who downloaded which file.
      </p>
      <p>
        The site serves its own fonts and images and does not load advertising or analytics scripts. Selecting a social
        sign-in takes you to that provider, where its own privacy policy applies. Hosting, database and email providers
        process the information they need to run these services. If you contact support, we receive the message and any
        files you send us. We may also disclose records when the law requires it.
      </p>

      <h2>When you need the internet</h2>
      <p>
        During setup, the app downloads its image model from Hugging Face and checks each file. The download is about 13
        GB on x64 or 35 GB on Apple silicon. Setup can resume a download or replace a damaged file. Choosing an
        additional chat model in the workspace starts another download from Hugging Face.
      </p>

      <p>
        After that you can make and edit pictures offline. The app doesn’t ask you to sign in, track what you do, send
        crash reports or check for updates.
      </p>

      <h2>What gets saved</h2>
      <p>
        Abliterato keeps each picture with the words and settings you used to make it. Those details are also saved
        inside the PNG file. If you share the original PNG, the person who receives it can read them.
      </p>
      <p>
        Open a picture in a chat and choose Show in Folder to see the original file in your file manager. Pictures live
        in the outputs folder inside Abliterato’s data folder. Setup shows the location on your computer.
      </p>

      <h2>If you connect an AI agent</h2>
      <p>
        In the personal agent workspace, chats, schedules and attached copies of files are saved on your computer. You
        choose which folder or running app a chat can use. A proposed file change or app action waits for your approval,
        even if the window is closed. So does a request to the internet: the assistant shows the address and anything it
        would send, and nothing goes out until you approve it. Apps you choose may have their own sync settings.
      </p>
      <p>
        An external assistant can also read the pictures you have made and ask Abliterato to make new ones. The
        connection is on your computer by default. If your agent uses an online service, anything it includes in your
        chat follows that service’s privacy policy.
      </p>

      <h2>Retention and your choices</h2>
      <p>
        An email link expires after 10 minutes and can be used once. Website sessions expire or can be ended by signing
        out. We keep account records while they are needed for your download account, support, security or legal
        obligations. Technical logs and backups follow the retention settings of the services that hold them. An
        aggregate download cannot be traced back to an account and is not removed when an account is deleted.
      </p>
      <p>
        To request access, correction, a copy or deletion of your website information, email{" "}
        <a href="mailto:support@paraworks.co">support@paraworks.co</a> from your account address. We may ask for
        information to verify your request. Depending on where you live, you may have other rights, including the right
        to object to processing or contact a data protection authority. Signing out or deleting a website account does
        not delete files on your computer. You control those files and any backups or copies you shared.
      </p>
      <h2>Paraworks policies and updates</h2>
      <p>
        Read the <a href="https://paraworks.co/privacy">Paraworks Privacy Policy</a> for information about visiting
        paraworks.co, contacting the company or booking a consultation. The{" "}
        <a href="/terms">Abliterato Terms of Service</a> cover this product. When our practices change, we will update
        this page and its date.
      </p>
    </DocPage>
  );
}
