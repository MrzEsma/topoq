# تپق (Topoq) — تایپ صوتی آفلاین ویندوز

یک دکمهٔ شناور برای تایپ با صدا در هر فیلد متنی ویندوز. روی دکمه کلیک کنید،
صحبت کنید و متن هم‌زمان در برنامه‌ای که فوکوس دارد تایپ می‌شود.

تشخیص گفتار با مدل‌های **Shenava Rizeh v1.5**، **Shenava Rizeh v1.6** و
**TinyASR Persian (Telegram)** کاملاً روی همین کامپیوتر انجام می‌شود؛ صدا به
اینترنت یا سرویس ابری ارسال نمی‌شود و کلید API لازم نیست. v1.6 انتخاب پیش‌فرض
است و هر سه مدل از تنظیمات یا منوی Tray قابل انتخاب‌اند. مدل TinyASR فقط فارسی
است؛ دو مدل Shenava از فارسی و انگلیسی پشتیبانی می‌کنند.

## اجرا

نسخهٔ آمادهٔ ویندوز را از [آخرین Release](https://github.com/MrzEsma/topoq/releases/latest)
دانلود کنید، فایل ZIP را از حالت فشرده خارج کنید و `Topoq.exe` را اجرا کنید.
این نسخه portable است و نصب جداگانه‌ای لازم ندارد.

برای اجرای مستقیم از سورس:

```powershell
cd C:\Users\Raitop_ir\projects\voice-typer
npm install
npm start
```

برای ساخت بستهٔ portable ویندوز:

```powershell
npm run package:win
```

1. روی فیلد متنی مقصد کلیک کنید.
2. دکمهٔ شناور را بزنید و صحبت کنید؛ دکمه قرمز می‌شود.
3. برای توقف و نهایی‌سازی متن دوباره دکمه را بزنید.
4. با راست‌کلیک روی دکمه، تنظیمات و گزینهٔ خروج در دسترس است.

در تنظیمات می‌توانید مدل، فارسی، انگلیسی یا هر دو زبان را انتخاب کنید. فارسی
زبان پیش‌فرض است. اجرای خودکار در استارت‌آپ ویندوز از منوی Tray کنترل می‌شود.

## معماری

```text
میکروفون
  → AudioWorklet (تبدیل به PCM تک‌کانالهٔ 16kHz)
  → tinyasr WebAssembly Worker
  → Shenava Rizeh v1.5/v1.6 یا TinyASR Persian + Silero VAD
  → متن موقت/نهایی
  → Typer (Win32 SendInput / Unicode)
  → فیلد متنی فوکوس‌شده
```

فایل‌های مدل در `assets/shenava/` همراه اپ قرار دارند؛ بنابراین بعد از نصب هیچ
دانلود یا اتصال شبکه‌ای لازم نیست.

## تست

```powershell
npx electron selftest.js
npx electron . --remote-debugging-port=9222
node scripts/testing/e2e-in-app.cjs
```

تست دوم بارگذاری واقعی مدل داخل Electron، جریان PCM میکروفون، توقف صحیح و کلیک
واقعی ویندوز را بررسی می‌کند.

## محدودیت‌های ویندوز

- برای تایپ در برنامه‌ای که با دسترسی Administrator اجرا شده، Topoq هم
  باید با همان سطح دسترسی اجرا شود.
- کنسول قدیمی `cmd.exe` ورودی Unicode را خوب پشتیبانی نمی‌کند؛ Windows Terminal
  مناسب‌تر است.
- هنگام ضبط، تایپ دستی هم‌زمان ممکن است با اصلاح متن موقت تداخل داشته باشد.

## مجوز و منابع

این پروژه به‌دلیل توزیع tinyasr و مدل Shenava تحت
`GPL-3.0-or-later` منتشر می‌شود؛ متن مجوز در `LICENSE` است.

- Models:
  - https://huggingface.co/Reza2kn/Shenava-Rizeh-v1.5
  - https://huggingface.co/Reza2kn/Shenava-Rizeh-v1.6
  - https://huggingface.co/TelegramMessenger/TinyASR
- Engine: https://github.com/dkaraush/tinyasr
- Voice activity detection: https://github.com/snakers4/silero-vad
