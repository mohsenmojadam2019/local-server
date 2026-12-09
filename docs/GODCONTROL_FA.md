# راهنمای استفاده از گادکنترل (GodControl)

گادکنترل به ChatGPT اجازه می‌دهد روی کامپیوترهایی که خودتان متصل کرده‌اید فایل بخواند، فایل بنویسد و (در صورت فعال بودن) دستور اجرا کند. مسیر کار:
ChatGPT ← `https://mcp.redcoweb.ir/mcp` (ورود با نام کاربری و رمز در `auth.redcoweb.ir`) ← هاب ← عامل (agent) روی دستگاه شما.

## ۱. تعیین رمز عبور (یک بار)

نام کاربری شما ایمیل `mohsenmojadam2019@gmail.com` است (`mohsenmojadm2019@gmail.com` هم پذیرفته می‌شود؛ بزرگی و کوچکی حروف مهم نیست).
لینک یک‌بار مصرف تعیین رمز را باز کنید (فقط ۶۰ دقیقه معتبر است) و یک رمز یکتا با حداقل ۱۲ کاراکتر انتخاب کنید. رمز فقط به صورت هش (scrypt) ذخیره می‌شود.
برای لینک جدید، روی سرور اجرا کنید:

```bash
sudo bash -c 'set -a; . /etc/godcontrol/auth.env; set +a; cd /opt/godcontrol-public/source/godcontrol && \
  node auth/password-setup-link.mjs --id-file /etc/godcontrol/owner-id'
```

آزمایش ورود: `https://auth.redcoweb.ir/login`

## ۲. افزودن کانکتور در ChatGPT

1. ChatGPT ← **Settings** ← **Apps & Connectors** (یا **Connectors**). اگر لازم است **Developer mode** را در **Advanced** روشن کنید.
2. **Create** / **Add custom connector** را بزنید.
3. نام: `GodControl` — آدرس MCP Server: `https://mcp.redcoweb.ir/mcp` — احراز هویت: **OAuth**.
4. **Create** / **Connect** را بزنید؛ صفحه ورود گادکنترل باز می‌شود. نام کاربری (ایمیل) و رمز را وارد کنید و در صفحه بعد **اجازه می‌دهم (Allow)** را بزنید.
5. در گفتگو، کانکتور GodControl را از منوی ابزارها (+) انتخاب کنید.

## ۳. اتصال یک دستگاه (یک دستور)

شناسه دستگاه (device id) باید در حساب شما یکتا باشد (حروف، عدد، `.` `_` `-`).

**لینوکس / مک:**

```bash
curl -fsSL https://mcp.redcoweb.ir/connect.sh | bash -s -- --device-id my-laptop
```

**ویندوز (PowerShell، بدون نیاز به Administrator):**

```powershell
& ([scriptblock]::Create((irm https://mcp.redcoweb.ir/connect.ps1))) -DeviceId my-pc
```

یا با تنظیمات پیش‌فرض (نام کامپیوتر به عنوان شناسه): `irm https://mcp.redcoweb.ir/connect.ps1 | iex`

پیش‌نیاز: Node.js نسخه ۲۲ یا بالاتر و git (ویندوز: `winget install -e --id OpenJS.NodeJS.LTS` و `winget install -e --id Git.Git`).

اسکریپت یک آدرس و یک کد نشان می‌دهد: `https://auth.redcoweb.ir/device` را در هر مرورگری (حتی گوشی) باز کنید، کد را وارد کنید، با نام کاربری و رمز وارد شوید و اجازه دهید. سپس اسکریپت راه‌اندازی خودکار (ویندوز: Scheduled Task، لینوکس: سرویس systemd کاربر، مک: launchd) را نصب می‌کند و صبر می‌کند تا دستگاه آنلاین شود.

پوشه‌های پیش‌فرض: ویندوز `C:\xampp\htdocs` و `%USERPROFILE%\projects`؛ لینوکس و مک پوشه خانه (`$HOME`).

## ۴. دیدن دستگاه‌ها

در ChatGPT بنویسید: «با GodControl فهرست دستگاه‌ها را نشان بده» (ابزار `devices_list`). برای دیدن مجوزهای یک دستگاه: «get_device_policy برای my-pc».

## ۵. روشن / خاموش کردن اجرای دستور (shell)

به صورت پیش‌فرض خاموش است. همان دستور اتصال را دوباره با این گزینه اجرا کنید:

- لینوکس / مک: روشن `--allow-shell` ، خاموش `--no-shell`
- ویندوز: روشن `-AllowShell` ، خاموش: اجرای دوباره بدون `-AllowShell`

## ۶. افزودن پوشه (root)

- لینوکس / مک: `--root /path/one --root /path/two` (فقط‌خواندنی: `--read-root /path`)
- ویندوز: `-Roots 'C:\xampp\htdocs','D:\work'` (فقط‌خواندنی: `-ReadOnlyRoots 'C:\logs'`)

هر بار فهرست کامل پوشه‌ها را بدهید؛ جایگزین فهرست قبلی می‌شود.

## ۷. حذف دستگاه

- لینوکس / مک: `curl -fsSL https://mcp.redcoweb.ir/connect.sh | bash -s -- --uninstall` و سپس در صورت تمایل `rm -rf ~/.godcontrol ~/.config/godcontrol`
- ویندوز: `& ([scriptblock]::Create((irm https://mcp.redcoweb.ir/connect.ps1))) -DeviceId my-pc -Uninstall` و سپس حذف پوشه `%LOCALAPPDATA%\GodControl`

## نکات امنیتی

- اسکریپت‌های اتصال هیچ رمز یا توکنی ندارند؛ هر دستگاه اعتبار خودش را از طریق ورود شما می‌گیرد.
- بعد از ۸ تلاش ناموفق از یک IP، یا ۱۰ تلاش ناموفق برای یک حساب در ۱۵ دقیقه، ورود موقتاً قفل می‌شود.
- اگر دستگاهی دیگر با همان شناسه آنلاین باشد، اتصال دوم رد می‌شود؛ شناسه دیگری انتخاب کنید.
