# Gradey Club invite page

The page a Gradey Club invite link opens: `https://gradey-9628e.web.app/i/<CODE>`.
It shows the friend's code, copies it on the way to the App Store, and opens
the app (`gradey://club/<CODE>`) when Gradey is already installed. It's static:
the code comes from the path and is never sent anywhere.

The images are made by `Scripts/make-club-icons.py`.

Deploy (Firebase project `gradey-9628e`, Hosting only):

```bash
cd club-invite && firebase deploy --only hosting
```

To move to a custom domain, add it in Firebase Hosting, then set the
`GRADEY_CLUB_INVITE_BASE_URL` secret of the `club-referrals` Edge Function
(for example `https://club.gradey.app/i/`) and update `og:image` here.
