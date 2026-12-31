// The built-in help guide: common questions with short answers. No AI, nothing
// leaves the browser. Answers use **bold**, "- " lists and [text](/path) links
// to the app's own pages. `pages` puts a topic under "On this page" there;
// `tags` are extra search words (other ways people ask). `admin` topics are
// shown to admins only.

export const HELP_CATEGORIES = ['Balances', 'Deposit', 'Staking', 'Transfer', 'Team & bonuses', 'Account & security', 'Admin'];

export const HELP_TOPICS = [
  // ---------- Balances ----------
  {
    id: 'balances', cat: 'Balances', pages: ['/', '/staking'],
    q: 'What are the three balances?',
    tags: 'wallet exchange earning monthly returns money coins difference',
    a: `Your coins are kept in three balances, shown as cards on the [Dashboard](/):
- **Exchange Balance**: SOL you bought on an exchange and deposited. Used for staking.
- **Earning Balance**: your referral and matching bonuses. It can pay up to 40% of a stake.
- **Monthly Returns**: your staking rewards. Convert them to your Exchange Balance to withdraw them.

Each card has **View summary** (the full history) and **Transfer**.`,
  },
  {
    id: 'total', cat: 'Balances', pages: ['/'],
    q: 'What is the Total Solana balance?',
    tags: 'total dashboard usd dollar value price kucoin',
    a: `It is your three balances added up, with an estimate in US dollars at the live KuCoin SOL price. The live price is also shown at the bottom of the menu.`,
  },
  {
    id: 'coin-switch', cat: 'Balances', pages: ['/', '/summary'],
    q: 'Why are my coins in SOL now? (BDX to SOL)',
    tags: 'bdx beldex sol solana switch convert conversion changed rate old coins',
    a: `Make A Deal switched its coin from BDX (Beldex) to **SOL** (Solana). Your BDX balances and the coins in your open stakes were converted to SOL at one KuCoin rate for everyone, so their USD value stayed the same. Your [Dashboard](/) shows the rate and your amounts, and [View Summary](/summary) shows the conversion entries. Earlier history stays in BDX.`,
  },
  {
    id: 'history', cat: 'Balances', pages: ['/', '/summary'],
    q: 'Where can I see all my transactions?',
    tags: 'download csv excel export report history statement summary ledger record movements view summary',
    a: `Open [View Summary](/summary), or press **View summary** on any balance card. It lists every movement, who it came from or went to, with filters and totals. **Download CSV** or **Download Excel** saves everything that matches your filters. You can also jump straight to the [Exchange](/summary?view=exchange), [Earning](/summary?view=earning) or [Monthly Returns](/summary?view=returns) history.`,
  },

  // ---------- Deposit ----------
  {
    id: 'deposit', cat: 'Deposit', pages: ['/deposit', '/'],
    q: 'How do I deposit SOL from an exchange?',
    tags: 'add coins buy fund top up send exchange address deposit',
    a: `On the [Deposit](/deposit) page:
1. Copy Make A Deal's Solana deposit address shown there.
2. Withdraw SOL to it from your exchange, choosing the **Solana (SOL)** network.
3. Enter the SOL amount you sent, paste the **Transaction ID** and attach a screenshot of the transfer.
4. Press **Submit for verification**.

An admin checks it and adds the SOL to your Exchange Balance. Send **only SOL on the Solana network** to that address; other coins or networks can't be recovered.`,
  },
  {
    id: 'txid', cat: 'Deposit', pages: ['/deposit'],
    q: 'Where do I find the Transaction ID?',
    tags: 'tx id hash txid transaction hash signature withdrawal history',
    a: `It is the Solana transaction signature, a code of about 88 letters and digits, shown in your exchange's **withdrawal history** for the SOL you sent. Copy it exactly; capital letters matter. Paste it on the [Deposit](/deposit) page. Each Transaction ID can be used only once.`,
  },
  {
    id: 'deposit-wait', cat: 'Deposit', pages: ['/deposit'],
    q: 'My deposit has not been added yet',
    tags: 'pending waiting not credited missing deposit approval status rejected stuck',
    a: `Deposits are checked by an admin by hand. Your requests are listed under **My deposits** on the [Deposit](/deposit) page with their status: Waiting for approval, Approved, or Rejected with a reason. The page checks for updates every 30 seconds.

If it has been waiting a long time, message an admin in [Chat](/chat). At most 5 requests can wait at once.`,
  },
  {
    id: 'supervisor', cat: 'Deposit', pages: ['/deposit'],
    q: 'How do I request coins from my supervisor?',
    tags: 'supervisor request upline sponsor provide',
    a: `If you are placed under a supervisor, choose **Request from my supervisor** on the [Deposit](/deposit) page and enter the SOL amount. Your supervisor provides it from their balance, or an admin approves it.`,
  },
  {
    id: 'wrong-coin', cat: 'Deposit', pages: ['/deposit'],
    q: 'Can I deposit other coins, like USDT?',
    tags: 'wrong coin usdt bitcoin eth bdx beldex other token network lost recover',
    a: `No. Send **only SOL**, on the **Solana** network, to the deposit address. Other coins, or SOL sent on another network, can't be recovered.`,
  },

  // ---------- Staking ----------
  {
    id: 'staking', cat: 'Staking', pages: ['/staking', '/'],
    q: 'How does staking work?',
    tags: 'stake invest package plan interest rate returns lock start',
    a: `On the [Staking](/staking) page, choose a package. Each shows its price in USDT, its monthly rate and number of months. Review the SOL amount at the live rate and request the stake.

An admin approves stake requests; the stake starts on approval, and rewards are released to your **Monthly Returns** on the 25th of every month at 9:30 PM India time.`,
  },
  {
    id: 'release-date', cat: 'Staking', pages: ['/staking', '/'],
    q: 'When are my monthly returns paid?',
    tags: 'monthly returns rewards release date 25 25th time when paid credited first month schedule',
    a: `On the **25th of every month at 9:30 PM India time**. Each release pays the full months your stake has completed by then, so the first one comes on the first 25th after a full month. Example: approved on 10 January, first release on 25 February.

Your next date is on the stake's card on the [Staking](/staking) page. If you withdraw a stake between releases, a completed month that wasn't released yet is paid with the withdrawal.`,
  },
  {
    id: 'stake-earning', cat: 'Staking', pages: ['/staking'],
    q: 'Can I pay for a stake with my Earning Balance?',
    tags: 'pay stake earning balance bonus 40 percent part',
    a: `Yes, partly. A stake is paid from your Exchange Balance, and up to **40%** of it can come from your Earning Balance.`,
  },
  {
    id: 'withdraw-wallet', cat: 'Balances', pages: ['/withdraw', '/'],
    q: 'How do I withdraw coins to my own wallet?',
    tags: 'withdraw withdrawal send out exchange balance own wallet address solana network fee 0.25 percent pending processing approved failed cancel transaction id',
    a: `Open [Withdraw](/withdraw):
1. Keep the network on **Solana (SOL)**, paste your own wallet address and enter the number of coins. The **0.25% fee** and what you will receive show at once: 1000 coins, fee 2.5, you receive 997.5.
2. Enter your [transaction password](/profile#transaction-password), press **Email me a code** and type the 6-digit code.
3. Review and confirm. The coins leave your Exchange Balance now and the request is **Pending**.

An admin then sends the coins (**Processing**, then **Approved**). You get a "Withdrawal processed" notice and email with the **Transaction ID**. If it is marked **Failed**, you see the reason and the full amount, fee included, returns to your Exchange Balance. You can cancel while it is Pending.

Check the address carefully: coins sent to a wrong address can't be recovered. Only Exchange Balance coins can be withdrawn; Monthly Returns must be converted first.`,
  },
  {
    id: 'withdraw-returns', cat: 'Balances', pages: ['/withdraw', '/'],
    q: 'How do I withdraw my Monthly Returns?',
    tags: 'monthly returns rewards convert exchange balance withdraw withdrawal fee',
    a: `Monthly Returns can't be withdrawn directly. Convert them first:
1. Press **Convert to Exchange** on the Monthly Returns card of the [Dashboard](/), or on the [Withdraw](/withdraw) page.
2. Enter the number of coins, review and confirm. They move to your Exchange Balance at once. Converting is free and can't be undone.
3. Withdraw them on the [Withdraw](/withdraw) page like any other Exchange Balance coins. The **0.25% fee** is charged there, once.`,
  },
  {
    id: 'emergency', cat: 'Staking', pages: ['/staking'],
    q: 'How and when can I withdraw my stake?',
    tags: 'withdraw withdrawal cancel stake early exit emergency principal maturity matured unlock get coins back 3 months 12 months',
    a: `It depends on how long the stake has run since approval:
1. **First 3 months:** no withdrawal.
2. **3 to 12 months:** a **Principal Withdrawal**. Every monthly reward earned so far is deducted from the principal. Give your Solana address on the [Withdraw](/withdraw) page; an admin approves it and sends the coins.
3. **From 12 months:** a **Maturity Withdrawal**. Press **Maturity withdrawal** on the [Withdraw](/withdraw) page: the full principal goes back to your Exchange Balance at once, and you keep all rewards earned. If you leave the stake running, it keeps earning until the plan ends.

Older stakes keep the terms they started with, shown on the stake's card.`,
  },

  // ---------- Transfer ----------
  {
    id: 'transfer', cat: 'Transfer', pages: ['/', '/staking'],
    q: 'How do I transfer coins to another member?',
    tags: 'send give pay move coins member friend transfer',
    a: `Press **Transfer** on any balance card on the [Dashboard](/), then:
1. Enter the number of coins (at least 0.01 SOL).
2. Type the member's name or username and pick them.
3. Enter your **transaction password**.
4. Press **Email me a code** and type the 6-digit code from the email.
5. Review and Confirm.

A transfer can't be undone, so check the member before you confirm.`,
  },
  {
    id: 'transfer-who', cat: 'Transfer', pages: ['/'],
    q: 'Who can I send coins to?',
    tags: 'anyone team downline cross-team earning exchange left right upline not found member missing allowed',
    a: `It depends on the balance:
- **Exchange Balance** and **Monthly Returns**: any active member, in any team.
- **Earning Balance**: only your own team, meaning members below you on the left or right, at any level. You can't send Earning coins to your upline or to other teams.`,
  },
  {
    id: 'transfer-bucket', cat: 'Transfer', pages: ['/'],
    q: 'Which balance does the receiver get the coins in?',
    tags: 'receiver destination wallet same balance arrives',
    a: `The same balance they left. Exchange goes to Exchange, Earning to Earning, Monthly Returns to Monthly Returns.`,
  },
  {
    id: 'code-email', cat: 'Transfer', pages: ['/', '/profile'],
    q: "I didn't get the code email",
    tags: 'otp code email not received spam junk resend verification',
    a: `- Check your **Spam** and **Promotions** folders. If it's there, mark it "Not spam" so the next one reaches your inbox.
- Wait 30 seconds and press **Resend code**.
- Make sure the email on your [Profile](/profile) is correct.

A code lasts 10 minutes and works only for that member, amount and balance.`,
  },
  {
    id: 'transfer-locked', cat: 'Transfer', pages: ['/'],
    q: 'Transfers are locked',
    tags: 'locked blocked wrong password attempts 30 minutes',
    a: `After 5 wrong transaction passwords, transfers are locked for **30 minutes**. Wait, then try again. If you've forgotten it, reset it in [Transaction password](/profile#transaction-password).`,
  },
  {
    id: 'transfer-undo', cat: 'Transfer', pages: ['/'],
    q: 'Can I cancel or undo a transfer?',
    tags: 'cancel undo reverse refund mistake wrong member',
    a: `No, a confirmed transfer can't be undone. If you sent coins to the wrong member, message them or an admin in [Chat](/chat).`,
  },
  {
    id: 'txn-password', cat: 'Transfer', pages: ['/profile', '/'],
    q: 'What is the transaction password and where do I set it?',
    tags: 'transaction password pin set create change second password',
    a: `It is a separate password used only for transfers, different from your login password. Set it the first time you open Transfer, or in [Transaction password](/profile#transaction-password) on your Profile. To change it, enter the current one.`,
  },
  {
    id: 'txn-forgot', cat: 'Transfer', pages: ['/profile'],
    q: 'I forgot my transaction password',
    tags: 'forgot reset lost transaction password',
    a: `In [Transaction password](/profile#transaction-password) on your Profile, choose **Forgot it? Email me a code**, then set a new one with the emailed code.`,
  },

  // ---------- Team & bonuses ----------
  {
    id: 'referral', cat: 'Team & bonuses', pages: ['/team'],
    q: 'How does the referral bonus work?',
    tags: 'referral bonus sponsor commission invite percent rate',
    a: `When someone you sponsored has a stake approved, you get a percentage of it in your Earning Balance. The current rate is shown on your [Team](/team) page.`,
  },
  {
    id: 'matching', cat: 'Team & bonuses', pages: ['/team', '/'],
    q: 'How does the matching bonus work?',
    tags: 'matching bonus left right binary pair percent rate daily monthly 9:30 pm time paid when',
    a: `You get a percentage of the smaller side's new staking business (Left or Right), paid to your Earning Balance **every day at 9:30 PM** India time.

The current rate is shown on your [Team](/team) page. Each payout covers what was newly matched since the last one. Business that isn't matched yet carries over to the next day, and resets to $0 after the payout on the last day of the month. See past payments in the [Matching bonus summary](/summary?view=matching).`,
  },
  {
    id: 'business', cat: 'Team & bonuses', pages: ['/', '/team'],
    q: 'What is "Business this month"?',
    tags: 'business left right team total this month',
    a: `On the [Dashboard](/), it shows this month's new staking in your Left and Right teams, in US dollars at the package price. [Team](/team) shows each side's total active stake, also in dollars. The matching bonus is based on the smaller side.`,
  },
  {
    id: 'team', cat: 'Team & bonuses', pages: ['/team'],
    q: 'Where can I see my team?',
    tags: 'team tree downline members sponsored left right',
    a: `Open [Team](/team) to see your team tree with Left and Right sides, the people you sponsored, and your bonuses.`,
  },

  {
    id: 'adduser', cat: 'Team & bonuses', pages: ['/team', '/team/add'],
    q: 'How do I add a new member to my team?',
    tags: 'add user create member new account register join invite refer',
    a: `Open [Add user](/team/add), choose **Left** or **Right**, fill in their details and press **Create user**. If that place is filled, they go to the bottom of that side. The Sponsor ID is prefilled with yours, and the sponsor earns the referral bonus.

They get an **activation email**. They open its link, choose their own password and can then sign in. You never need to know their password.`,
  },

  // ---------- Account & security ----------
  {
    id: 'forgot-login', cat: 'Account & security', pages: [],
    q: 'I forgot my login password',
    tags: 'forgot reset login password sign in cannot',
    a: `On the sign-in page, press **Forgot password?**. A 6-digit code is emailed to you; use it to set a new login password.`,
  },
  {
    id: 'activate', cat: 'Account & security', pages: [],
    q: 'How do I activate my new account?',
    tags: 'activate activation email link verify new account inactive cannot sign in not activated',
    a: `A new account must be activated before you can sign in. Open the **activation link** emailed to you when your account was created (check your spam folder too) and choose your password. The link works once, for 48 hours. If it expired or didn't arrive, press **Get a new activation link** on the sign-in page and enter your username or email, or ask your admin to resend it.`,
  },
  {
    id: 'ids', cat: 'Account & security', pages: ['/profile', '/'],
    q: 'Where is my Crypto ID and Sponsor ID?',
    tags: 'crypto id sponsor id member id referral code copy',
    a: `Your **Crypto ID** is on the [Dashboard](/) with a Copy button, and on your [Profile](/profile). Your **Sponsor ID** is on your [Profile](/profile).`,
  },
  {
    id: 'profile', cat: 'Account & security', pages: ['/profile'],
    q: 'How do I update my name or details?',
    tags: 'name first last edit profile change details phone email',
    a: `Open your [Profile](/profile) to see and update your personal information.`,
  },
  {
    id: 'never-share', cat: 'Account & security', pages: [],
    q: 'Someone is asking for my password or code',
    tags: 'scam fraud security share password code otp phishing safe',
    a: `**Never share** your password, transaction password, email codes, recovery phrase or private keys, with anyone. Admins will never ask for them. If someone does, report the message in [Chat](/chat).`,
  },
  {
    id: 'buy-sell', cat: 'Account & security', pages: ['/chat'],
    q: 'How do I buy or sell coins with other members?',
    tags: 'buy sell trade offer request price accept ignore deal market',
    a: `Open [Chat](/chat) and choose **Buy & Sell**. Post a request with the number of coins and your price; every member is notified.

- **Accept** opens a private chat with the member who posted. Several members can accept, each in a separate chat.
- **Ignore** hides the request from your list.
- **Close request** when you're done. It closes by itself after 7 days.

Make A Deal doesn't hold coins or payments for these deals, and a coin transfer can't be undone. Only deal with someone you trust.`,
  },
  {
    id: 'chat', cat: 'Account & security', pages: ['/chat'],
    q: 'How do I contact an admin?',
    tags: 'contact support help admin message chat talk report',
    a: `Open [Chat](/chat) and message an admin by username. A red number on the menu shows unread messages. Inappropriate messages can be reported with **Report**.`,
  },
  {
    id: 'theme', cat: 'Account & security', pages: [],
    q: 'How do I switch light and dark mode?',
    tags: 'dark mode light theme night colour color moon sun',
    a: `Press the moon or sun button: at the bottom of the menu on a computer, or in the top bar on a phone.`,
  },
  {
    id: 'logout', cat: 'Account & security', pages: [],
    q: 'How do I log out?',
    tags: 'log out sign out logout exit',
    a: `Press **Log out** in the top-right corner of the page.`,
  },

  // ---------- Admin (admins only) ----------
  {
    id: 'a-deposits', cat: 'Admin', admin: true, pages: ['/admin'],
    q: 'How do I approve a deposit?',
    tags: 'approve deposit verify reject transaction id screenshot queue',
    a: `Open [Deposits](/admin?tab=Deposits). Check the Transaction ID and the screenshot, then approve, optionally with an adjusted amount, or reject with a reason. **Never approve based only on a transaction hash**; the proof must be checked.`,
  },
  {
    id: 'a-login', cat: 'Admin', admin: true, pages: ['/admin'],
    q: 'Why do I need an emailed code to sign in?',
    tags: 'admin sign in login code otp two step verification security 2fa',
    a: `Admin accounts can change balances, so a password alone is not enough. After your password, enter the 6-digit code emailed to you. It works once, for 10 minutes. If you get a code you didn't ask for, someone knows your password: change it at once.`,
  },
  {
    id: 'a-ops', cat: 'Admin', admin: true, pages: ['/admin'],
    q: 'Where do I approve deposits, stakes and withdrawals?',
    tags: 'pending badge number count notification approve deposit stake request emergency principal early withdrawal operations',
    a: `In [Operations](/admin?tab=Operations): deposit requests, stake requests, withdrawals to members' own wallets and early withdrawals. For a withdrawal to an own wallet, press **Start processing**, send the net amount, then paste the Transaction ID and press **Approve**. Use **Fail** only if no coins were sent: it returns the full amount. The number next to **Operations** in the menu shows how many are waiting, and updates by itself every few seconds.`,
  },
  {
    id: 'a-adjust', cat: 'Admin', admin: true, pages: ['/admin'],
    q: "How do I adjust a member's balance?",
    tags: 'adjust credit debit balance top up correct users',
    a: `In [Users](/admin?tab=Users), search the member, open their details and use **Adjust SOL balance**. A reason is required, and every change is recorded in the audit log.`,
  },
  {
    id: 'a-find', cat: 'Admin', admin: true, pages: ['/admin'],
    q: 'How do I find a transaction?',
    tags: 'find search transaction export filter log',
    a: `[Transactions](/admin?tab=Transactions) lists every deposit, credit, withdrawal and member transfer, with filters and export.`,
  },
  {
    id: 'a-reports', cat: 'Admin', admin: true, pages: ['/admin'],
    q: 'How do I get a daily, monthly or yearly report?',
    tags: 'report day month year wise download csv excel export totals exchange earning monthly returns',
    a: `Open [Reports](/admin?tab=Reports) and choose **Day-wise**, **Month-wise** or **Year-wise**. It adds up the coins in and out of the Exchange Balance, Earning Balance and Monthly Returns. Filter by balance, dates or one member, and press **View** on a line to see its transactions. Both the report and the transactions can be downloaded as CSV or Excel. Days are India time.`,
  },
  {
    id: 'a-super', cat: 'Admin', admin: true, pages: ['/admin'],
    q: 'What can only the Super Admin do?',
    tags: 'super admin permissions rates referral matching monthly returns earning bonus block unblock grant admin plans deposit settings announcements',
    a: `Only the Super Admin can block or unblock users, grant admin access, set the [rates](/admin?tab=Rates) (referral, matching and earnings bonus), create or change [Plans](/admin?tab=Plans) and their Monthly Returns rates, change the deposit settings (the central address) and post announcements.`,
  },
];

const STOP = new Set('a an and are can do does for from get go how i in is it me my of on or the to what when where which who why with you your'.split(' '));

// Lower-case words without common endings, so "staking", "stakes" and "stake" match.
const stem = (w) => (w.length > 4 ? w.replace(/(ing|ed|es|s|e)$/, '') : w);
const words = (s) => s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w)).map(stem);

// Loose word match: "transfers" finds "transfer", "deposited" finds "deposit".
const near = (w, t) => t === w || (w.length >= 4 && t.length >= 4 && (t.startsWith(w) || w.startsWith(t)));

// Topics for a search, best first: question words count most, then tags, then the answer.
export function searchTopics(topics, query) {
  const qw = words(query);
  if (!qw.length) return [];
  return topics
    .map((t) => {
      const fields = [[words(t.q), 3], [words(t.tags || ''), 2], [words(t.a), 1]];
      let score = 0;
      let matched = 0;
      for (const w of qw) {
        let best = 0;
        for (const [list, weight] of fields) if (list.some((x) => near(w, x))) best = Math.max(best, weight);
        score += best;
        if (best) matched += 1;
      }
      return { t, score, matched };
    })
    .filter((r) => r.matched > 0 && r.matched >= Math.ceil(qw.length / 2))
    .sort((a, b) => b.matched - a.matched || b.score - a.score)
    .map((r) => r.t);
}
