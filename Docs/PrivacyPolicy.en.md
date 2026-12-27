# Privacy Policy

**Published and effective on 27 December 2026.**

Section 3.5 explains how to share school data with an external assistant and how to disconnect it. To use ChatGPT, both the user and the student whose records are connected must be at least 13. Google allows custom apps in Gemini only from age 18. See section 8 for details.

This Privacy Policy explains how **Open Side**, operated by **Filip Bukovina** ("we", "us" or "our"), processes personal data through **Gradey** and its related services.

Gradey is an unofficial school-system client for students and parents. It is available on supported Apple devices, including iPhone, iPad, Apple Watch and Mac, with companion widgets. Gradey is independent of Bakaláři, Strava.cz and TŠ Vavruška; those organisations do not operate or endorse the app.

## 1. Who is responsible for your data

The controller is **Filip Bukovina**, publishing Gradey as **OpenSide** at [openside.tech](https://openside.tech).

- Privacy requests: **filip@openside.tech**
- Additional contact: **tom@openside.tech**

## 2. What this policy covers

This policy covers Gradey ID, connected school and canteen accounts, school-data features, friends' timetables, the optional dance-class connection, Apple Watch and widgets, the personal Planner and optional Calendar export, Gradey on the web and connections to external assistants, support, purchases and notifications.

It does not replace the policies of your school, the official school or canteen systems, or services you use independently of Gradey.

## 3. Data we process

### 3.1 Gradey ID

Gradey ID uses Sign in with Apple. Depending on your choices and what Apple provides, we receive an account identifier, your name and your email address or Apple's private relay address.

Our account backend, hosted by Supabase, stores your Gradey account, linked-account records and preferences. It supports account settings, data export and account deletion.

### 3.2 Bakaláři accounts and passwords

**School sign-in, linking and reconnecting do not upload your Bakaláři password to Gradey's backend.**

For direct school sign-in, your device sends your school username and password to your school's HTTPS server. Gradey keeps these credentials in the device's Keychain so it can sign in directly to the school again when needed. The Apple Watch behaviour described in section 3.4 also applies.

When you link a Bakaláři account to Gradey ID, our backend processes:

- The URL of your school's server.
- Your username, account identifiers and display information, such as your name and school name.
- School-session access and refresh tokens, with related expiry information.
- School data used for the cloud features described below.

Gradey establishes a separate school-token session for background mark checks. **Session tokens are sensitive information: they can allow access to your school data while valid.** We store backend session tokens in encrypted form. Our background service uses session tokens to check for new marks; where supported, a refresh token can renew that access. It does not sign in using a stored school password.

If the background session no longer works, reconnect your school account in Gradey. A device without its own local school session also needs school sign-in.

Only connect accounts you are authorised to use. This protection concerns school-sign-in requests; do not include passwords in AI chats, support messages or attachments, where they would become part of the content you submit.

### 3.3 Other connected accounts and school data

For Strava.cz, Gradey uses local credentials to sign in to the canteen service. Linked-account data sent to our backend includes session, service, canteen and account identifiers, without the password.

Depending on your school and the features you use, Gradey processes names, class information, marks, subjects, absences, timetables, homework, Komens messages and noticeboard posts with their attachments, report cards, teacher and room information, and canteen or meal data.

In the app, your device retrieves timetables, attendance, homework, Komens and report cards directly. When you mark homework as done or open an unread Komens message, the device sends the new status to your school. Report card estimates are calculated on the device. Background cloud checks fetch marks and maintain related history and notifications. School information may appear in local caches, widgets and on Apple Watch. When you use Gradey on the web or connect an assistant, the Gradey server also fetches the school data needed for that service.

### 3.4 Apple Watch and widgets

The iPhone can transfer school data and authentication information to a paired Apple Watch, including school credentials, so the Watch can refresh data directly from the school. The Watch may therefore hold its own local copy of your school password and session tokens.

Widgets use locally shared data to display their supported features. Protect your device passcodes, and sign out or unpair devices before giving them to someone else.

### 3.5 Connecting ChatGPT and other assistants

Connecting via MCP is optional. Start in your assistant and check the service name, domain and selected school account in Gradey on your iPhone. After approval, the service can read data from that account repeatedly until access ends. It does not receive your school password or school access tokens. It cannot change marks, attendance or homework status.

When the assistant requests data, Gradey’s server reads the school system, performs the requested calculations and sends the result to the assistant provider. OpenAI receives results for ChatGPT, Anthropic for Claude and Google for Gemini. Depending on the tool, results can include the student’s name, class, school, marks, weights, comments, averages, timetable changes, subjects, groups, teachers, rooms, attendance and excuse status, homework text, deadlines, completion status and attachment names. An overview can return several categories at once.

The assistant may send Gradey a subject, date range, hypothetical marks and their weights. Gradey can estimate a weighted average or flag when attendance is nearing a limit. These tools do not share Komens messages, report cards, personal Planner notes or friends’ timetables. Keep credentials and other students’ data out of your prompts.

**Gemini.** When it makes a request, Gemini may also send Gradey information from your chat or other connected services. Under [Google’s privacy notice](https://support.google.com/gemini/answer/13594961?hl=en), people may review some conversations. Before connecting, consider what the results could reveal about you or the student.

**Disconnecting.** In Gradey, go to Settings → Web & Apps and remove the connection to stop future access. This does not erase results and conversations already held by the provider. Manage them with that provider under its own policy, such as [ChatGPT](https://openai.com/policies/privacy-policy/), [Claude](https://www.anthropic.com/legal/privacy) or [Gemini](https://support.google.com/gemini/answer/13594961?hl=en).

The former built-in Gradey AI feature is no longer available in the current app. If you used it, contact **filip@openside.tech** to request deletion of earlier conversations and related records.

### 3.6 In-app support

Gradey uses Intercom for support on supported platforms. After the app's age-confirmation step, an unidentified support session may start before you send a message. "Unidentified" does not mean that no technical data is processed.

If you contact support, Intercom and we may process your messages, contact details you provide, technical device/app information and attachments you choose to send. Camera, microphone or photo access is optional and depends on the attachment you select. You can write to support without granting those permissions.

### 3.7 Purchases

Apple processes payments for tips and support subscriptions. RevenueCat processes purchase and entitlement information so Gradey can recognise support status and apply relevant benefits or usage limits.

We do not receive your full payment-card details or Apple ID password through these purchases. Purchase and subscription management is also subject to Apple's terms.

### 3.8 Notifications

If you enable push notifications, our backend processes a device push token, device-registration details and your notification preferences. These allow us to send updates such as new-mark alerts. The content shown on your lock screen depends on your selected detail settings.

You can change notification preferences in Gradey and system settings. Turning off notifications in system settings controls what the device displays; it does not necessarily delete the backend token immediately. Uninstalling the app is also not an account-deletion request.

### 3.9 Operational and security information

To pair devices, manage access and prevent misuse we process user and account identifiers, the service name and domain, session identifiers and tokens, connection time, expiry, last activity and a hash of the IP address. Infrastructure providers may process IP addresses, device and connection information, request times, errors and security events.

We do not sell your personal data or use third-party advertising networks in Gradey.

### 3.10 Personal Planner and Calendar

Personal Planner items, including titles, notes, dates and related settings, are stored locally by Gradey. They are not uploaded to Gradey's backend by the Planner feature. Optional daily Planner reminders are scheduled locally on this device and respect notification permission, quiet hours and lock-screen privacy settings. They do not discover new school information while the app is closed.

If you enable Calendar export, Gradey requests permission to create and manage its events in Apple Calendar. It can access existing Calendar information needed to find, update or remove those events. Exported information may sync through the calendar account you use, such as iCloud or another provider, under that provider's settings and policy.

You can use the Planner without Calendar access. Personal Planner items are kept separately from school caches and are not automatically erased when you disconnect a school account. Homework that the Planner shows from your school comes from the school data described in section 3.3; it is not stored as a personal Planner item.

### 3.11 Friends' timetables

Gradey can show the timetable of a friend, partner or classmate next to yours. You choose how to add each one:

- **Their Bakaláři login.** Your friend enters their username and password on your device. The device sends them to their school's HTTPS server and keeps the login and the resulting school session in this device's Keychain, tied to this device, so Gradey can load the timetable again when the session expires. Gradey uses this login only to load their timetable, never their marks, absences or messages.
- **The school's public timetable.** If the school publishes its timetable, Gradey downloads the selected class from the school's server. No login is needed.
- **A PDF or photo.** Gradey reads the file on your device, using the PDF's text or Apple's on-device text recognition for photos. The file is not uploaded. You can check and correct the result before it is saved.

Friends' names, where each timetable comes from, and their timetables are stored only on your device. They are not sent to Gradey's backend, external assistants, Apple Watch or widgets.

Only add someone with their agreement, and only use a login they chose to enter on your device. A Bakaláři login gives access to their whole school account on the school's server, even though Gradey only uses it for the timetable; your friend can withdraw it at any time by changing their password. Removing a friend in Settings deletes their stored login and timetable from your device, and signing out of Gradey removes all friends.

### 3.12 Dance classes (TŠ Vavruška)

Gradey can optionally connect a TŠ Vavruška youth dance course. You enter the course password from your course card, and your device sends it to vavruska.info over HTTPS to find your course. Gradey does not store that password. It keeps your course and the course's private calendar link in this device's Keychain, because the link works without a password.

Lesson dates, notice-board posts and ticket-sale dates are downloaded from vavruska.info and cached on your device. Reminders for the start of ticket sales are scheduled locally. None of this is sent to Gradey's backend. Disconnecting the course in Settings removes the course, its cached data and its reminders from your device.

### 3.13 Gradey Club

Gradey Club is an invite program. Every Gradey ID has a personal six-character code and an invite link (gradey-9628e.web.app, served by Google's Firebase Hosting). The invite page is static: it reads the code from the address in the browser and doesn't send it anywhere.

When you enter a friend's code, Gradey's backend stores which Gradey ID the code belongs to, which Gradey ID used it, the date and the invite's status. So that each school account counts only once, it also stores a one-way fingerprint (SHA-256) of your linked school account, made from the school's address and the student identifier. The fingerprint can't reveal your name, school or login. The person who invited you sees only the date you accepted and the reward's status, not your name, school or Gradey ID.

The reward is added a week later if you still have a Gradey ID with a linked school account by then. The Club icon and colour you pick are stored only on your device.

## 4. Why we process data

We use personal data to provide the features you request, maintain your account, retrieve school information, deliver notifications, provide support, recognise purchases and protect the service.

Under the GDPR, the applicable legal basis depends on the processing:

- **Contract — Article 6(1)(b):** processing necessary to provide requested account, school, notification, support and purchase-related services.
- **Legitimate interests — Article 6(1)(f):** necessary and proportionate security, abuse prevention and operational diagnostics, taking account of your rights and interests.
- **Consent — Article 6(1)(a):** optional sharing with an assistant you approve and other optional processing where consent is requested and required. You can withdraw consent without affecting the lawfulness of earlier processing.
- **Legal obligations — Article 6(1)(c):** processing required to comply with applicable law.

Device permissions control access to features such as Calendar, photos or the microphone. Granting a device permission does not make every use of the resulting information lawful. More information about these grounds is available from the [European Commission](https://commission.europa.eu/law/law-topic/data-protection/information-business-and-organisations/legal-grounds-processing-data_en).

## 5. Who receives data

Depending on the features you use, recipients include:

- **Open Side / Filip Bukovina:** operation of Gradey and its services.
- **Apple:** authentication, payments, notifications, device services and any Apple cloud services you use.
- **Supabase:** Gradey ID, linked accounts, encrypted session and push tokens, preferences and school data used for background marks, history and notifications.
- **Vercel and Supabase** host the web service, process requests and manage and secure connections.
- **The assistant provider you choose**, such as OpenAI for ChatGPT, Anthropic for Claude or Google for Gemini, receives the results described in section 3.5 after approval.
- **Google Firebase** may retain records from the former Gradey AI feature, including conversations, usage and consent.
- **Intercom:** support sessions, messages, attachments and associated technical information.
- **RevenueCat:** purchase and entitlement processing.
- **Your school, your friends' schools, your canteen, TŠ Vavruška and your calendar provider:** information necessary for connections and actions you request.

Providers may act as our processors or as independent controllers for their own services, depending on the activity. We may also disclose information where required by law or necessary to establish, exercise or defend legal claims.

## 6. International transfers

Some providers operate outside the European Economic Area or may access data from other countries. Where GDPR transfer safeguards are required, transfers must be covered by an applicable adequacy decision or appropriate safeguards, such as the European Commission's Standard Contractual Clauses.

Contact **filip@openside.tech** for information about the safeguards applicable to your data.

## 7. Retention and deletion

We retain account records, linked-account information and associated service data while needed to provide the service or meet an applicable legal requirement. Retention depends on the purpose of the record, whether your account or connection remains active, outstanding support or security matters, and any legal requirement to retain it.

**Assistant connections.** The QR code is valid for 60 seconds and a confirmation code for up to 5 minutes. Access lasts up to 30 days and expires after 14 days of inactivity. The age declaration is included in the access grant. Gradey does not create a separate archive of assistant responses when handling queries. Expiry does not automatically erase session records, security logs or backups. These may remain subject to the criteria above and providers’ operational schedules. Contact **filip@openside.tech** for details or deletion of a specific record.

You can disconnect linked accounts, request an export and delete your Gradey ID through the available account controls. Deleting Gradey ID removes its account and associated records from our active Gradey ID backend. It does not delete the account held by your school, canteen, Apple or another independent service.

AI conversations, support records and purchase records may be held in separate systems. Use their available deletion controls or contact us for a request covering those records. We may retain limited information where necessary for a legal obligation, a security matter or a legal claim.

**Gradey Club:** Deleting your Gradey ID deletes your code and removes your Gradey ID from every invite. The school-account fingerprint on a used invite stays, so one school account can't collect the reward again by creating a new Gradey ID; the fingerprint alone doesn't identify you.

On-device data and Calendar exports are separate from backend records. Signing out clears the relevant school session and removes friends' logins and timetables, but personal Planner data can remain. Deleting the app does not guarantee removal of every Keychain item, cloud record, Watch copy or exported Calendar event. Manage those records through the relevant app, device or service controls.

## 8. Children and school-account permissions

Gradey processes school information that may concern children. Only connect an account you are entitled to use, whether as the student, a parent, a guardian or another authorised person.

The app asks users to select an age group. Users under 16, including those under 13, are asked to confirm parent or guardian permission before continuing. This is a self-declaration stored on the device; the age check does not collect a full date of birth or verify a guardian's identity.

**ChatGPT is for ages 13+.** Before seeing a QR code you must confirm that you and the student whose records you connect are both at least 13. Do not connect a child under 13, even through a parent account. This is a self-declaration without collecting birth dates. You must also meet the minimum age in your country. Under the [OpenAI terms](https://openai.com/policies/terms-of-use/), users under 18 need a parent’s or guardian’s permission. Disconnect and contact us immediately if an account was connected in error.

**Gemini is for ages 18+.** Google allows custom apps in Gemini only for users aged 18 or over with a personal Google Account and Gemini history turned on. The feature is in English and availability may vary by country. See [Google’s help page](https://support.google.com/gemini/answer/17209137?hl=en) for details.

Where parental authorisation is legally required for a particular use or consent-based processing, that authorisation must be obtained. If you believe a child's data is being processed without the required permission, contact us so we can review access and any removal request.

## 9. Your rights

Subject to the applicable conditions and exceptions, GDPR rights include access, correction, erasure, restriction, objection and data portability. You can withdraw consent for processing based on consent and complain to a supervisory authority. Rights also apply to certain decisions made solely through automated processing. See the [European Commission's explanation of individual rights](https://commission.europa.eu/law/law-topic/data-protection/information-individuals_en).

Use the available in-app export and deletion controls or write to **filip@openside.tech**. We may request information needed to verify that you are authorised to make the request.

Official school records remain under the school's or school-system operator's control. Gradey cannot correct a school's official record on its own; contact the school about those corrections.

## 10. Security

Security measures include HTTPS connections, device Keychain storage, encryption of stored backend session tokens, backend access controls and App Check for protected requests.

Local school-session Keychain records, including friends' logins and the dance-course calendar link, are configured for the device that stores them rather than Keychain synchronisation between devices. Transfers to a paired Apple Watch are handled separately as described above.

No system can guarantee absolute security. Protect your Gradey ID, school account and device passcodes. School-access tokens still need protection even when a password is not uploaded to Gradey.

## 11. Changes to this policy

We may revise this policy when the app, data processing or applicable requirements change. The effective date will identify the current version, and material changes will be communicated through the app or Help Center where appropriate.

The policy is available in [English](https://gradey.openside.tech/privacy/en) and [Czech](https://gradey.openside.tech/privacy/cs).

## 12. Contact and complaints

Privacy requests: **filip@openside.tech**. Additional contact: **tom@openside.tech**.

You may complain to the Czech Office for Personal Data Protection, **Úřad pro ochranu osobních údajů (ÚOOÚ)**, Pplk. Sochora 27, 170 00 Praha 7, Czech Republic. Current contact details are on the [ÚOOÚ website](https://uoou.gov.cz/en/consultation/contact). You may also contact the competent supervisory authority in your country of residence, work or the place of an alleged infringement.
