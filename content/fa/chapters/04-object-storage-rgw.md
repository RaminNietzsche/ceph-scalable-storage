---
chapter: 4
id: ch04
title: "ذخیره‌سازی شیء با RADOS Gateway"
part: main
lang: fa
---

::: {.tldr}

- RGW یک سرور HTTP بی‌حالت است که S3 و Swift را روی RADOS پیاده می‌کند؛ چند نمونه از آن را پشت سرویس ingress در cephadm اجرا کنید.
- هر شیء S3 به یک head، چند tail و یک مدخل در bucket index تبدیل می‌شود؛ pool ایندکس را replicated و روی SSD نگه دارید.
- user، subuser، tenant و account سطوح متفاوت هویت‌اند؛ برای طراحی تازه account را (از Squid به بعد) در نظر بگیرید.
- versioning، object lock، lifecycle، storage class، policy، SSE و اعلان رویداد، RGW را به سرویس کامل S3 تبدیل کرده‌اند؛ قاعده‌ی lifecycle برای multipartهای ناتمام را فراموش نکنید و بدانید gc فضا را بعداً آزاد می‌کند.

```bash
ceph orch apply rgw objstore --placement="label:rgw count-per-host:1" --port=8080
```

[![معماری RGW: نمونه‌های بدون حالت پشت load balancer و poolهای جداگانه برای index، داده و فراداده](figures/ch04/f01_arch.png)](#fig-04-f01_arch)

:::

# پیش از شروع {#sec-04-1}

## این فصل به چه سؤال‌هایی جواب می‌دهد؟ {#sec-04-1-1}

ذخیره‌سازی شیء سریع‌ترین بخش در حال رشد دنیای ذخیره‌سازی است: پشتیبان‌ها، آرشیو رسانه، لاگ‌ها، دیتاست‌های یادگیری ماشین، artifactهای CI و حتی «دریاچه‌ی داده». API عملاً استاندارد این حوزه **Amazon S3** است و **RADOS Gateway** (RGW) پیاده‌سازی Ceph از آن است. در این فصل:

- ذخیره‌سازی شیء چه فرقی با بلوک و فایل دارد و RGW چطور آن را روی RADOS پیاده می‌کند؟
- چطور RGW را با cephadm مستقر و پشت load balancer قرار دهیم؟
- کاربر، کلید، subuser، tenant و account چیست و کدام را کی به کار ببریم؟
- چطور با S3 (s3cmd و aws-cli) و Swift به RGW دسترسی داشته باشیم و DNS مجازی bucket را پیکربندی کنیم؟
- RGW را چطور با Keystone و Hadoop S3A یکپارچه کنیم؟
- قابلیت‌های امروزی مثل نسخه‌بندی، lifecycle، object lock، سیاست bucket و اعلان رویداد چطور کار می‌کنند؟

## پیش‌نیاز {#sec-04-1-2}

کلاستر فصل ۱ و میزبان ceph-node4 با برچسب `rgw`، به‌علاوه‌ی client-node1 برای ابزارهای کلاینت.

# آشنایی با ذخیره‌سازی شیء در Ceph {#sec-04-2}

## شیء، bucket و API {#sec-04-2-1}

در ذخیره‌سازی شیء، هیچ درخت پوشه یا بلوک قابل‌بازنویسی وجود ندارد. داده در قالب **شیء** ذخیره می‌شود: یک کلید (نام)، محتوای باینری و فراداده. اشیاء در **bucket**ها (در اصطلاح Swift: container) دسته‌بندی می‌شوند و از طریق HTTP با فعل‌هایی مثل PUT، GET، HEAD و DELETE دسترسی پیدا می‌کنند. شیء معمولاً یک‌جا نوشته و یک‌جا خوانده می‌شود؛ تغییر بخشی از شیء یعنی بازنویسی کل آن. همین سادگی است که مقیاس عظیم و دسترسی از هر جای اینترنت را ممکن می‌کند.

| ویژگی | بلوک (RBD) | فایل (CephFS) | شیء (RGW) |
|---|---|---|---|
| رابط | دستگاه بلوکی | POSIX | HTTP (S3/Swift) |
| واحد دسترسی | بلوک | بایت در فایل | کل شیء (با range read) |
| فراداده | ندارد | مجوزها، زمان‌ها | دلخواه، به‌همراه برچسب‌ها |
| مقیاس معمول | ترابایت در هر دیسک | میلیون‌ها فایل | میلیاردها شیء |
| کاربرد | VM، پایگاه داده | اشتراک فایل، HPC | پشتیبان، رسانه، داده‌ی تحلیلی |

## RGW روی RADOS {#sec-04-2-2}

radosgw یک سرور HTTP بدون حالت است (frontend پیش‌فرض آن از Nautilus به بعد **Beast** مبتنی بر Boost.Asio است و frontend قدیمی civetweb کنار گذاشته شده). هر درخواست S3 یا Swift را به مجموعه‌ای از عملیات RADOS ترجمه می‌کند. چون حالتی در خود RGW نگه داشته نمی‌شود، هر تعداد نمونه را می‌توان پشت load balancer قرار داد.

![معماری RGW: نمونه‌های بدون حالت پشت load balancer و poolهای جداگانه برای index، داده و فراداده](figures/ch04/f01_arch.png){#fig-04-f01_arch}

## poolهای RGW {#sec-04-2-3}

RGW در یک استقرار ساده (zone پیش‌فرض) این poolها را می‌سازد:

| pool | محتوا | توصیه |
|---|---|---|
| `.rgw.root` | تعریف realm، zonegroup و zone | کوچک؛ تکثیری |
| `default.rgw.control` | اشیای watch/notify برای هماهنگی cache بین نمونه‌ها | کوچک |
| `default.rgw.meta` | فراداده‌ی کاربران و bucketها | روی SSD در صورت امکان |
| `default.rgw.log` | لاگ‌های همگام‌سازی، lifecycle، usage | کوچک تا متوسط |
| `default.rgw.buckets.index` | index هر bucket در omap | **حتماً روی SSD/NVMe و تکثیری** |
| `default.rgw.buckets.data` | داده‌ی اشیاء | تکثیری یا EC؛ بزرگ‌ترین pool |
| `default.rgw.buckets.non-ec` | فراداده‌ی بارگذاری چندبخشی | تکثیری |

::: {.warn}
pool index را هرگز erasure-coded نکنید (EC از omap پشتیبانی نمی‌کند) و آن را روی HDD نگذارید. هر PUT و DELETE یک به‌روزرسانی omap در index است و index کند یعنی کل RGW کند. یک قاعده‌ی CRUSH مبتنی بر device class برای index روی NVMe یکی از مؤثرترین بهینه‌سازی‌های RGW است.
:::

## شیء S3 در RADOS {#sec-04-2-4}

![یک شیء S3 بیست‌مگابایتی در RADOS: شیء head با فراداده و manifest، اشیای tail برای بقیه‌ی داده، و یک ورودی در shard مربوط به index](figures/ch04/f02_object.png){#fig-04-f02_object}

- **head object:** نخستین بخش داده (به‌طور پیش‌فرض تا ۴ مگابایت؛ `rgw_max_chunk_size`) به‌همراه فراداده‌ی شیء در xattr و یک **manifest** که فهرست بقیه‌ی قطعات را دارد.
- **tail objects:** بقیه‌ی داده در اشیای جداگانه (نام‌هایی با پیشوند `__shadow_` یا در بارگذاری چندبخشی `__multipart_`).
- **ورودی index:** یک کلید در omap یکی از shardهای index bucket؛ برای فهرست‌گیری (ListObjects) استفاده می‌شود.

::: {.deep}
چون index هر bucket در omap اشیای RADOS است، یک bucket با صدها میلیون شیء اگر shard نشود، یک شیء omap غول‌پیکر می‌سازد که scrub، بازیابی و حتی عملیات عادی را کند می‌کند و هشدار `LARGE_OMAP_OBJECTS` می‌دهد. **resharding پویا** (پیش‌فرض از Luminous) با رسیدن تعداد اشیاء هر shard به آستانه‌ی `rgw_max_objs_per_shard` (پیش‌فرض ۱۰۰٬۰۰۰) تعداد shardها را خودکار افزایش می‌دهد. در Tentacle بیشتر پردازش reshard پیش از قفل کردن نوشتن‌ها انجام می‌شود تا اثرش بر کلاینت‌ها کمتر شود.
:::

# استقرار و پیکربندی RADOS Gateway {#sec-04-3}

## استقرار با cephadm {#sec-04-3-1}

در گذشته RGW را دستی با بسته‌ها و ceph-deploy روی یک گره جداگانه نصب می‌کردند. با cephadm یک دستور کافی است:

```bash
ceph orch host label add ceph-node4 rgw
ceph orch host label add ceph-node3 rgw
ceph orch apply rgw objstore --placement="label:rgw count-per-host:1" --port=8080
ceph orch ls rgw
ceph orch ps --daemon-type rgw
curl http://ceph-node4:8080
```

پاسخ خالی `ListAllMyBucketsResult` با کاربر anonymous یعنی RGW بالاست. برای کنترل بیشتر، از spec به زبان YAML استفاده کنید:

```yaml
service_type: rgw
service_id: objstore
placement:
  label: rgw
  count_per_host: 2
networks:
  - 192.168.56.0/24
spec:
  rgw_frontend_port: 8080
  rgw_frontend_type: beast
```

## load balancer با سرویس ingress {#sec-04-3-2}

cephadm یک سرویس `ingress` دارد که HAProxy و keepalived را مستقر می‌کند و یک IP مجازی جلوی نمونه‌های RGW قرار می‌دهد:

```yaml
service_type: ingress
service_id: rgw.objstore
placement:
  hosts: [ceph-node3, ceph-node4]
spec:
  backend_service: rgw.objstore
  virtual_ip: 192.168.56.100/24
  frontend_port: 443
  monitor_port: 1967
  ssl: true
```

```bash
ceph orch apply -i ingress.yaml
ceph orch ls ingress
```

در نسخه‌های جدید (Tentacle و Umbrella) زیرسیستم **certmgr** در cephadm گواهی‌های امضاشده توسط cephadm را برای چنین سرویس‌هایی خودکار تولید و تمدید می‌کند، یا گواهی شما را می‌پذیرد و برای گواهی‌های در آستانه‌ی انقضا هشدار سلامت می‌دهد.

::: {.tip}
در production، TLS را یا در load balancer پایان دهید یا در خود Beast (با `rgw_frontend_ssl_certificate`). اگر در HAProxy پایان می‌دهید، مطمئن شوید RGW نشانی واقعی کلاینت را از هدر `X-Forwarded-For` می‌خواند (`rgw_remote_addr_param = http_x_forwarded_for`)؛ وگرنه سیاست‌های مبتنی بر IP و لاگ‌ها نشانی load balancer را می‌بینند.
:::

::: {.debug}
اگر پس از apply نمونه‌ای از RGW بالا نیامد، `ceph orch ps --daemon-type rgw` و `ceph health detail` را ببینید. شایع‌ترین دلیل در کلاسترهای کوچک، هشدار `TOO_MANY_PGS` یا خطای ساخت pool به دلیل رسیدن به `mon_max_pg_per_osd` است، چون RGW چند pool تازه می‌سازد. راه دیگر بررسی، `cephadm logs --name rgw.objstore.ceph-node4.xxxx` روی میزبان است.
:::

## جدا کردن خواندن و نوشتن جلوی RGW {#sec-04-3-3}

سرویس ingress بالا همه‌ی RGWهای یک سرویس را پشت یک backend در HAProxy می‌گذارد؛ قالب cephadm (`haproxy.cfg.j2`) فقط یک `default_backend` دارد. بعضی نصب‌ها به‌جای آن دو گروه می‌خواهند: یک دسته daemon RGW برای خواندن (مثلاً مبدأ یک CDN یا دانلودکننده‌های زیاد) و دسته‌ای دیگر برای نوشتن (ورود داده)، تا هجوم یک نوع درخواست threadها و اتصال‌های نوع دیگر را نگیرد. RGW وضعیتی در خودش نگه نمی‌دارد (بخش «RGW روی RADOS» در بالا)؛ پس درون یک zone هر دو گروه روی همان poolهای RADOS می‌خوانند و می‌نویسند: این جداسازی ابزاری برای ظرفیت و جداسازی بار است، نه یک نسخه‌ی دیگر از داده.

با cephadm، دو گروه را به‌صورت دو سرویس RGW در همان zone مستقر کنید، مثلاً `rgw.s3-read` و `rgw.s3-write` با placement و پورت خودشان، و یک HAProxy که خودتان مدیریت می‌کنید جلوی آن‌ها بگذارید. دستورهای زیر با راهنمای پیکربندی HAProxy 3.2 بررسی شده‌اند:

```text
frontend s3
    mode http
    bind :443 ssl crt /etc/haproxy/s3.pem
    option forwardfor
    timeout client 60s
    # METH_GET is a predefined ACL: it matches GET and HEAD
    acl is_read METH_GET
    acl is_cors METH_OPTIONS
    use_backend rgw_read if is_read or is_cors
    default_backend rgw_write          # PUT, POST, DELETE and everything else

backend rgw_read
    mode http
    balance leastconn
    timeout connect 5s
    timeout server 60s
    option httpchk
    http-check send meth HEAD uri / ver HTTP/1.1 hdr host s3.example.com
    server rgw-r1 10.0.1.11:8080 check
    server rgw-r2 10.0.1.12:8080 check

backend rgw_write
    mode http
    balance leastconn
    timeout connect 5s
    timeout server 60s
    option httpchk
    http-check send meth HEAD uri / ver HTTP/1.1 hdr host s3.example.com
    server rgw-w1 10.0.1.21:8080 check
    server rgw-w2 10.0.1.22:8080 check
```

نکته‌هایی که از روی متد HTTP به‌تنهایی معلوم نمی‌شوند:

- **POST همیشه نوشتن نیست.** در S3، POST بارگذاری چندبخشی را آغاز و کامل می‌کند و چند شیء را یک‌جا حذف می‌کند، ولی چند درخواست خواندنی مانند S3 Select را هم حمل می‌کند (S3 Select منسوخ شده است: از Umbrella 21.2.1 و در main، پیش‌فرض `rgw_disable_s3select` برابر `true` است). فرستادن همه‌ی POSTها به نویسنده‌ها امن است، چون هر دو گروه همان داده را می‌بینند؛ فقط آن خواندن‌ها از ظرفیت نویسنده‌ها استفاده می‌کنند.
- **بارگذاری چندبخشی یک‌جا می‌ماند.** بخش‌ها درخواست PUT هستند و آغاز و پایان POST است؛ پس کل بارگذاری به گروه نوشتن می‌رود.
- **امضا تحت تأثیر قرار نمی‌گیرد.** امضای SigV4 سرآیند Host و مسیر را پوشش می‌دهد. HAProxy در حالت HTTP با این پیکربندی آن‌ها را تغییر نمی‌دهد، و `rgw_dns_name` یا نام‌های میزبان zonegroup همچنان باید با نامی که کلاینت‌ها به کار می‌برند یکی باشد (بخش «DNS و دسترسی virtual-host» در پایین).
- **بررسی سلامت.** `HEAD /` همان چیزی است که قالب ingress در cephadm برای RGW به کار می‌برد (`option httpchk HEAD / HTTP/1.0`)؛ اینجا با `http-check send` نوشته شده است، شکلی که راهنمای 3.2 شرح می‌دهد.

::: {.warn}
**backend خواندن را بدون پذیرفتن خواندن کهنه به zone دیگری نفرستید.** در multisite داده میان zoneها ناهم‌گام جابه‌جا می‌شود: `radosgw-admin sync status` روی zone ثانویه shardهایی را که «behind» هستند و «oldest incremental change not applied» را نشان می‌دهد (فصل ۵ و مستندات multisite). کلاینتی که از راه zone اصلی می‌نویسد و بلافاصله از راه zone ثانویه می‌خواند، ممکن است `404 NoSuchKey` یا نسخه‌ی قبلی شیء را بگیرد. برای کلاینت‌هایی که خواندن پس از نوشتن لازم دارند یک مسیر در همان zone نگه دارید، و zone دیگر را فقط جایی برای خواندن به کار ببرید که برنامه تأخیر را تحمل می‌کند. zone ثانویه‌ای که با `--read-only` ساخته شده باشد نوشتن را رد می‌کند؛ پس یک PUT که اشتباه هدایت شده باشد به‌جای نوشته شدن در آنجا شکست می‌خورد.
:::

# کاربران، کلیدها و مستأجرها {#sec-04-4}

## ساختن کاربر radosgw {#sec-04-4-1}

کاربران RGW مستقل از کاربران cephx هستند و در pool فراداده‌ی RGW نگه داشته می‌شوند. ابزار مدیریت آن‌ها `radosgw-admin` است:

```bash
radosgw-admin user create --uid=alice --display-name="Alice" --email=alice@example.com
radosgw-admin user info --uid=alice
radosgw-admin user list
radosgw-admin key create --uid=alice --key-type=s3 --gen-access-key --gen-secret
radosgw-admin user suspend --uid=alice
radosgw-admin user enable --uid=alice
```

از Tentacle 20.2.5 می‌توان یک bucket را به‌تنهایی معلق کرد، بی‌آنکه صاحبش معلق شود؛ مثلاً وقتی یک bucket باید برای بررسی یک رخداد امنیتی بسته شود ولی بقیه‌ی bucketهای همان کاربر باید کار کنند. درخواست‌های S3 به bucket معلق با `403 BucketSuspended` رد می‌شوند و خروجی `bucket stats` فیلد `suspended` را نشان می‌دهد:

```bash {since=tentacle}
radosgw-admin bucket suspend --bucket=builds
radosgw-admin bucket stats --bucket=builds | jq .suspended
radosgw-admin bucket unsuspend --bucket=builds
```

خروجی `user create` یک جفت `access_key` و `secret_key` دارد که کلاینت S3 برای امضای درخواست‌ها (AWS Signature v4) استفاده می‌کند.

::: {.warn}
خروجی `radosgw-admin user info` کلید محرمانه را به‌صورت متن ساده نشان می‌دهد. آن را در تیکت، چت یا لاگ CI کپی نکنید. برای تحویل کلید به تیم‌ها از یک سامانه‌ی مدیریت رمز (مثلاً Vault) استفاده کنید و کلیدهای قدیمی را دوره‌ای چرخش دهید (`key create` و سپس `key rm`).
:::

## سهمیه و محدودیت نرخ {#sec-04-4-2}

```bash
radosgw-admin quota set --quota-scope=user --uid=alice --max-size=500G --max-objects=10000000
radosgw-admin quota enable --quota-scope=user --uid=alice
radosgw-admin quota set --quota-scope=bucket --uid=alice --max-objects=5000000
radosgw-admin quota enable --quota-scope=bucket --uid=alice
radosgw-admin ratelimit set --ratelimit-scope=user --uid=alice --max-read-ops=1000 --max-write-ops=200
radosgw-admin ratelimit enable --ratelimit-scope=user --uid=alice
```

محدودیت نرخ از Quincy اضافه شده است و در Umbrella پاسخ محدودیت نرخ هدر `Retry-After` هم دارد که کلاینت‌های خوش‌رفتار برای عقب‌نشینی از آن استفاده می‌کنند.

Umbrella (21.2.0) همچنین محدودیت‌های جداگانه‌ای برای فهرست‌کردن bucket و برای درخواست‌های DELETE آورد، یعنی `--max-list-ops` و `--max-delete-ops` در `radosgw-admin ratelimit set` (پیش‌فرض `0`، نامحدود)، و بازه‌ی انباشت قابل‌تنظیم `rgw_ratelimit_interval`. (در راه، روی شاخه‌ی main: API REST داشبورد برای محدودیت نرخ کاربر و bucket و فرم‌ها و نمای جزئیاتش همین دو محدودیت یعنی `max_list_ops` و `max_delete_ops` را می‌گیرند. فراخوانی‌های `PUT` حالا فقط فیلدهایی را عوض می‌کنند که بفرستید، پس فیلدی که نفرستید مقدارش می‌ماند، و `0` آن محدودیت را غیرفعال می‌کند.)

## subuser و کلید Swift {#sec-04-4-3}

API Swift از مفهوم subuser استفاده می‌کند: هویتی زیرمجموعه‌ی یک کاربر با سطح دسترسی مشخص و کلید مخصوص Swift.

```bash
radosgw-admin subuser create --uid=alice --subuser=alice:swift --access=full
radosgw-admin key create --subuser=alice:swift --key-type=swift --gen-secret
```

## tenant و account {#sec-04-4-4}

![دو سازوکار چندمستأجری: tenant برای جداسازی فضای نام bucketها و account (از Squid) برای مدیریت سلف‌سرویس کاربران و سیاست‌ها به سبک IAM](figures/ch04/f03_tenancy.png){#fig-04-f03_tenancy}

در RGW نام bucketها به‌طور پیش‌فرض در کل کلاستر یکتاست. **tenant** یک فضای نام جداگانه می‌سازد تا دو مشتری بتوانند bucket هم‌نام داشته باشند:

```bash
radosgw-admin user create --tenant=acme --uid=bob --display-name="Bob at ACME"
# نام کامل کاربر: acme$bob ، و bucketها در فضای acme
```

از Squid، **account** مفهومی شبیه حساب AWS اضافه کرده است: یک account مالک کاربران، گروه‌ها، نقش‌ها و سیاست‌هاست و «کاربر ریشه»ی آن می‌تواند از طریق APIهای سازگار با IAM، بدون دخالت مدیر کلاستر، کاربران و کلیدها را مدیریت کند.

```bash {since=squid}
radosgw-admin account create --account-name=acme --email=ops@acme.example
radosgw-admin user create --uid=acme-root --display-name="ACME root" \
  --account-id=<account-id> --account-root --gen-secret --gen-access-key
radosgw-admin quota set --quota-scope=account --account-id=<account-id> --max-size=10T
radosgw-admin quota enable --quota-scope=account --account-id=<account-id>
```

::: {.note}
یادداشت‌های انتشار Tentacle اعلام می‌کنند که قابلیت‌های IAM مبتنی بر tenant (مانند CreateRole و PutUserPolicy در سطح tenant و STS Lite) به نفع account منسوخ شده‌اند و زودتر از نسخه‌ی V حذف نخواهند شد. خود tenant برای جداسازی فضای نام باقی می‌ماند. برای طراحی تازه‌ی چندمستأجری، از account شروع کنید.
:::

# دسترسی با API سازگار با S3 {#sec-04-5}

## DNS و دسترسی virtual-host {#sec-04-5-1}

S3 دو سبک نشانی‌دهی دارد: **path-style** (`https://s3.example.com/bucket/key`) و **virtual-hosted-style** (`https://bucket.s3.example.com/key`). بسیاری از SDKهای جدید پیش‌فرض را سبک دوم گذاشته‌اند. برای پشتیبانی از آن:

1. یک رکورد wildcard در DNS بسازید: `*.s3.example.com` به IP مجازی load balancer.
2. به RGW بگویید نام دامنه‌اش چیست:

```bash
ceph config set client.rgw rgw_dns_name s3.example.com
ceph orch restart rgw.objstore
```

در استقرار چند zonegroup، نام‌های میزبان در فیلد `hostnames` تعریف zonegroup قرار می‌گیرند (فصل ۵). گواهی TLS هم باید wildcard (`*.s3.example.com`) باشد.

::: {.sim name="sigv4"}
:::

## s3cmd {#sec-04-5-2}

```bash
sudo dnf install -y s3cmd      # یا pip install s3cmd
s3cmd --configure              # access key، secret key و endpoint
# یا مستقیم در ~/.s3cfg:
cat > ~/.s3cfg <<'C'
[default]
access_key = <ACCESS>
secret_key = <SECRET>
host_base = s3.example.com
host_bucket = %(bucket)s.s3.example.com
use_https = True
C
s3cmd mb s3://photos
s3cmd put cat.jpg s3://photos/
s3cmd ls s3://photos
s3cmd get s3://photos/cat.jpg /tmp/cat.jpg
s3cmd info s3://photos/cat.jpg
```

## aws-cli و SDKها {#sec-04-5-3}

```bash
aws configure --profile ceph                      # کلیدها
aws --profile ceph --endpoint-url https://s3.example.com s3 mb s3://backups
aws --profile ceph --endpoint-url https://s3.example.com s3 cp ./db.dump s3://backups/
aws --profile ceph --endpoint-url https://s3.example.com s3api list-objects-v2 --bucket backups
aws --profile ceph --endpoint-url https://s3.example.com s3 presign s3://backups/db.dump --expires-in 3600
```

::: {.warn}
برخی نسخه‌های جدید SDKهای AWS به‌طور پیش‌فرض checksumهای جدید یکپارچگی داده (مثل CRC32 در هدرهای `x-amz-checksum-*`) را برای هر PUT می‌فرستند. پشتیبانی RGW از این قابلیت‌ها در نسخه‌های مختلف متفاوت است؛ اگر پس از ارتقای SDK خطای امضا یا «InvalidArgument» دیدید، یادداشت‌های انتشار نسخه‌ی RGW خود را بررسی کنید و در صورت لزوم در پیکربندی کلاینت، ارسال checksum را به حالت «فقط وقتی لازم است» برگردانید. یادداشت‌های Umbrella هم یک رگرسیون SigV4 در نسخه‌های 19.2.6 و 20.2.4 را گزارش می‌کنند که بارگذاری‌های presigned PUT با Content-Type امضانشده را رد می‌کرد و اصلاح شده است.
:::

## بارگذاری چندبخشی {#sec-04-5-4}

برای اشیای بزرگ (معمولاً بالای ۱۰۰ مگابایت) از **multipart upload** استفاده کنید؛ aws-cli و s3cmd خودکار این کار را انجام می‌دهند. بارگذاری‌های نیمه‌کاره فضا اشغال می‌کنند و در فهرست اشیاء دیده نمی‌شوند. یک قاعده‌ی lifecycle برای پاک کردنشان اضافه کنید (`AbortIncompleteMultipartUpload`) و گاهی با `radosgw-admin bucket list --bucket=<b>` یا `aws s3api list-multipart-uploads` بررسی‌شان کنید.

# دسترسی با API Swift {#sec-04-6}

```bash
pip install python-swiftclient
swift -A http://s3.example.com:8080/auth/1.0 -U alice:swift -K '<SWIFT_SECRET>' stat
swift -A http://s3.example.com:8080/auth/1.0 -U alice:swift -K '<SWIFT_SECRET>' post container01
swift -A http://s3.example.com:8080/auth/1.0 -U alice:swift -K '<SWIFT_SECRET>' upload container01 report.pdf
swift -A http://s3.example.com:8080/auth/1.0 -U alice:swift -K '<SWIFT_SECRET>' list container01
```

bucketها در S3 و containerها در Swift یک چیزند: فایلی که با Swift بارگذاری شده با S3 هم دیده می‌شود (به شرطی که کاربر یکی باشد).

# یکپارچه‌سازی با OpenStack Keystone {#sec-04-7}

در ابرهای OpenStack معمولاً می‌خواهیم کاربران با همان هویت Keystone به ذخیره‌سازی شیء دسترسی داشته باشند و RGW در catalog به‌عنوان سرویس `object-store` ثبت شود.

![جریان احراز هویت Swift با Keystone: RGW توکن را نزد Keystone اعتبارسنجی می‌کند و برای هر پروژه خودکار کاربر می‌سازد](figures/ch04/f04_keystone.png){#fig-04-f04_keystone}

```bash
# در Keystone
openstack service create --name swift --description "Ceph RGW" object-store
openstack endpoint create --region RegionOne object-store public \
  "https://s3.example.com/swift/v1/AUTH_%(project_id)s"
# در Ceph
ceph config set client.rgw rgw_keystone_url https://keystone.example.com:5000
ceph config set client.rgw rgw_keystone_admin_user rgw
ceph config set client.rgw rgw_keystone_admin_password_path /etc/ceph/keystone.pass
ceph config set client.rgw rgw_keystone_admin_domain Default
ceph config set client.rgw rgw_keystone_admin_project service
ceph config set client.rgw rgw_keystone_accepted_roles "member,admin"
ceph config set client.rgw rgw_keystone_implicit_tenants true
ceph config set client.rgw rgw_swift_account_in_url true
ceph config set client.rgw rgw_s3_auth_use_keystone true
```

::: {.tip}
مستندات RGW گزینه‌ی `rgw_keystone_admin_password_path` را به گذاشتن رمز به‌صورت متن ساده در پیکربندی ترجیح می‌دهند. با cephadm می‌توانید فایل را از طریق `extra_container_args`/mount یا `ceph config-key` در اختیار کانتینر بگذارید. RGW برای Keystone فقط از API نسخه‌ی ۳ استفاده می‌کند؛ گزینه‌ی قدیمی `rgw_keystone_api_version` در Tentacle حذف شد و از آن نسخه به بعد `ceph config set` آن را نمی‌پذیرد. `rgw_s3_auth_use_keystone` امکان استفاده از اعتبارنامه‌های EC2 در Keystone (`openstack ec2 credentials create`) برای S3 را فراهم می‌کند. در Umbrella، الزام قدیمی admin token برای Keystone حذف شده و نقش‌های Keystone به محیط ارزیابی سیاست IAM تزریق می‌شوند.
:::

# یکپارچه‌سازی با Hadoop و Spark از طریق S3A {#sec-04-8}

اکوسیستم Hadoop از طریق کانکتور **S3A** به هر سرویس سازگار با S3 وصل می‌شود. این یعنی می‌توانید HDFS را برای ذخیره‌سازی سرد یا حتی اصلی با RGW جایگزین کنید و محاسبه و ذخیره‌سازی را از هم جدا مقیاس دهید.

```xml
<!-- core-site.xml -->
<property><name>fs.s3a.endpoint</name><value>https://s3.example.com</value></property>
<property><name>fs.s3a.path.style.access</name><value>true</value></property>
<property><name>fs.s3a.access.key</name><value>ACCESS</value></property>
<property><name>fs.s3a.secret.key</name><value>SECRET</value></property>
<property><name>fs.s3a.connection.ssl.enabled</name><value>true</value></property>
<property><name>fs.s3a.committer.name</name><value>magic</value></property>
```

```bash
hadoop fs -mkdir s3a://analytics/raw
hadoop fs -put events.parquet s3a://analytics/raw/
spark-submit --conf spark.hadoop.fs.s3a.endpoint=https://s3.example.com job.py
```

::: {.deep}
نوشتن خروجی کارهای Spark روی ذخیره‌سازی شیء چالش «rename» دارد: commit سنتی Hadoop پوشه‌ی موقت را rename می‌کند که در S3 یعنی کپی و حذف همه‌ی اشیاء. **S3A committers** (مثل directory و magic) این مشکل را با بارگذاری چندبخشی که فقط در لحظه‌ی commit نهایی می‌شود حل می‌کنند. برای بارهای سنگین تحلیلی روی RGW حتماً یکی از این committerها را فعال کنید. اسناد خود Hadoop درباره‌ی پیش‌نیازهای سازگاری (مثلاً پشتیبانی از multipart و فهرست‌گیری سازگار) راهنمای خوبی است؛ RGW سازگاری قوی read-after-write دارد.
:::

# از درون کد: bucket index، manifest و مسیر PUT در RGW {#sec-04-9}

## دو جای جدا برای یک شیء S3 {#sec-04-9-1}

RGW هر شیء S3 را در دو مکان مستقل ثبت می‌کند. یکی **ورودی bucket index** است که در omap اشیای شارد در pool index قرار دارد و برای List و آمار bucket استفاده می‌شود. دیگری **خود داده** است که در pool داده به شکل یک head و صفر یا چند tail ذخیره می‌شود. هماهنگ نگه داشتن این دو، بدون تراکنش توزیع‌شده، با یک پروتکل دومرحله‌ای سبک روی کلاس `cls_rgw` انجام می‌شود.

![مسیر PUT یک شیء. radosgw شماره‌ی شارد را از hash نام شیء محاسبه می‌کند. ابتدا متد cls به نام bucket_prepare_op یک ورودی با حالت PENDING_MODIFY و یک tag یکتا در شارد ثبت می‌کند. سپس head (شامل حداکثر ۴MiB اول داده و xattrهای manifest، ACL و etag) و stripeهای tail نوشته می‌شوند. در پایان bucket_complete_op ورودی را با اندازه، etag و mtime به حالت COMPLETE می‌برد و یک رکورد bilog برای همگام‌سازی multisite می‌سازد. اگر RGW بین این دو مرحله از کار بیفتد، ورودی pending باقی می‌ماند و بعداً با dir_suggest_changes (هنگام list) یا radosgw-admin bucket check اصلاح می‌شود](figures/ch04/s01_put.png){#fig-04-s01_put}

| ثابت/گزینه | مقدار (main) | منبع |
|---|---|---|
| پیشوند شیء شارد index | `.dir.` | `rgw/services/svc_bi_rados.cc` |
| تعداد شارد پیش‌فرض bucket جدید | 11 | `default_bucket_index_max_shards` در `rgw_zone_types.h` |
| rgw_override_bucket_index_max_shards | 0 (یعنی مقدار zonegroup) | `rgw.yaml.in` |
| rgw_dynamic_resharding | true | `rgw.yaml.in` |
| rgw_max_objs_per_shard | 100000 | آستانه‌ی resharding پویا |
| rgw_safe_max_objects_per_shard | 102400 | آستانه‌ی هشدار `bucket limit check` |
| rgw_max_chunk_size | 4_M | بیشینه‌ی داده در head |
| rgw_obj_stripe_size | 4_M | اندازه‌ی هر stripe در tail |
| rgw_bucket_index_max_aio | 128 | موازی‌سازی عملیات روی شاردها |

حالت‌های ورودی index در `cls_rgw_types.h`: `CLS_RGW_STATE_PENDING_MODIFY = 0`، `CLS_RGW_STATE_COMPLETE = 1`، `CLS_RGW_STATE_UNKNOWN = 2`.

![چیدمان فیزیکی. در pool index، هر bucket به N شیء .dir.<marker>.<shard> تقسیم می‌شود و ورودی‌ها در omap آن‌ها نگهداری می‌شوند. در pool داده، head با نام <marker>_<key> و tailها با پیشوند __shadow_ ذخیره می‌شوند. در multipart هر part یک شیء __multipart_ جداست و CompleteMultipartUpload فقط manifest را می‌سازد و داده را کپی نمی‌کند. tail اشیای حذف‌شده یا بازنویسی‌شده به‌صورت ناهمگام در صف GC (کلاس rgw_gc) پاک می‌شوند](figures/ch04/s02_layout.png){#fig-04-s02_layout}

```text
pseudocode: put_obj (خلاصه‌ی این کتاب از rgw_rados.cc و cls_rgw.cc)
  shard = hash(key) % num_shards
  tag   = unique_op_tag()
  cls_call(index[shard], "rgw.bucket_prepare_op", {key, tag, op=ADD})
  write head  oid="<marker>_<key>"   data[0:4MiB], xattrs{manifest, acl, etag}
  for i, chunk in stripes(data[4MiB:], 4MiB):
      write tail oid="<marker>__shadow_<prefix>_<i>"
  cls_call(index[shard], "rgw.bucket_complete_op", {key, tag, size, etag, mtime})
      # درون OSD: ورودی COMPLETE + به‌روزرسانی header آمار + bilog entry
  if old version existed: enqueue old tail to GC
```

::: {.deep}
چرا bucketهای بسیار بزرگ کند می‌شوند: List با ترتیب الفبایی باید از **همه‌ی** شاردها بخواند و نتایج را merge کند؛ هزینه‌ی آن با تعداد شارد رشد می‌کند. از طرف دیگر، شارد بیش از حد بزرگ (میلیون‌ها کلید omap) باعث کندی compaction در RocksDB، scrub طولانی و هشدار `LARGE_OMAP_OBJECTS` می‌شود. dynamic resharding تعادل این دو را خودکار برقرار می‌کند، ولی در multisite فقط وقتی کار می‌کند که ویژگی `resharding` روی zonegroup فعال باشد و همه‌ی zoneهای آن zonegroup آن را پشتیبانی کنند (ثابت آن در `rgw/rgw_zone_features.h` تعریف شده است؛ بررسی: `radosgw-admin zonegroup get | jq .enabled_features`).
:::

::: {.debug}
فرمان‌های بررسی:
:::

```bash
radosgw-admin bucket stats --bucket=photos | jq '.num_shards, .usage'
radosgw-admin bucket limit check | jq '.[].buckets[] | select(.fill_status!="OK")'
radosgw-admin reshard list ; radosgw-admin reshard status --bucket=photos
radosgw-admin object stat --bucket=photos --object=a.jpg | jq '.manifest'
radosgw-admin bucket check --bucket=photos --check-objects   # بدون --fix فقط گزارش
radosgw-admin gc list --include-all | jq length
ceph health detail | grep -A3 LARGE_OMAP
```

::: {.sim name="rgwput"}
:::

# RGW با عدد: shard ایندکس، reshard، فهرست‌گیری و manifest {#sec-04-10}

چهار الگوریتم این بخش تعیین می‌کنند یک شیء S3 در کدام شیء ایندکس ثبت شود، bucket کی و به چند shard تقسیم شود، فهرست‌گیری مرتب از bucket چقدر داده از OSDها می‌خواند و بایت‌های خود شیء در چه شیءهای RADOS با چه نامی ذخیره شوند. همه‌ی ارجاع‌ها به main در نوامبر 2026 است و عددها با بازپیاده‌سازی پایتونی همان توابع حساب شده‌اند. منطق کاهش shard در reshard پویا و جزئیات چند ضریب در نسخه‌های اخیر اضافه یا عوض شده‌اند. پیش از تکیه بر آن‌ها، کد نسخه‌ی خود را بررسی کنید.

## انتخاب shard ایندکس {#sec-04-10-1}

::: {.algo #alg-04-1 title="نگاشت کلید شیء به shard ایندکس bucket" src="src/rgw/services/svc_bi_rados.h :: RGWSI_BucketIndex_RADOS::bucket_shard_index؛ src/rgw/driver/rados/rgw_tools.h :: rgw_shards_mod؛ src/common/ceph_hash.cc :: ceph_str_hash_linux" complexity="O(طول کلید)"}
:::

```text
pseudocode
key = نام شیء   (برای قطعه‌های multipart: کلید شیء نهایی، تا همه‌ی قطعه‌ها در یک shard باشند)
sid  = ceph_str_hash_linux(key)                         # hash = (hash + (c<<4) + (c>>4)) × 11 برای هر بایت
sid2 = sid XOR ((sid AND 0xFF) << 24)                    # بیت‌های کم‌ارزش را به بالا می‌برد
shard = n ≤ 7877 ? sid2 mod 7877 mod n : sid2 mod 65521 mod n
oid ایندکس = ".dir." + bucket_marker + "." + shard   (با نسل لایه، ".dir.<marker>.<gen>.<shard>")
```

**مثال عددی.** برای کلید `photos/2026/11/img_0001.jpg`، مقدار ceph_str_hash_linux عدد 2668161921 است. بایت پایین آن 0x81 است و پس از XOR با 0x81000000 عدد 503901057 به دست می‌آید. 503901057 mod 7877 mod 11 = 5، پس با 11 shard (پیش‌فرض zonegroup برای bucket تازه) ورودی در `.dir.<marker>.5` می‌نشیند. کلید بعدی، `img_0002.jpg`، به shard ‏10 می‌رود و `logs/app.log` به shard ‏9. اگر bucket به 23 shard برود، همین سه کلید به shardهای 18، 21 و 2 جابه‌جا می‌شوند. به همین دلیل reshard باید **همه‌ی** ورودی‌ها را بازنویسی کند. برای 100000 کلید پشت‌سرهم با الگوی `img_NNNNNN.jpg`، کمترین shard ‏9031 و بیشترین 9162 ورودی گرفت، یعنی ±1 درصد حول میانگین 9091. این hash ضعیف است، اما برای نام‌های معمولی پخش خوبی می‌دهد.

![سمت چپ: پخش 100000 کلید پشت‌سرهم میان 11 shard ایندکس. خط‌چین میانگین است و همه‌ی shardها در حدود یک درصد آن هستند. سمت راست: سه کلید نمونه گام‌به‌گام از hash تا شماره‌ی shard، هم برای 11 و هم برای 23 shard. مرحله‌ی XOR بایت پایین hash را به بایت بالا می‌برد، چون باقی‌مانده‌ی تقسیم بر عدد اول کوچک بیشتر به بیت‌های پایین حساس است](figures/ch04/f08_bishard.png){#fig-04-f08_bishard}

## reshard پویا: کی و به چند shard؟ {#sec-04-10-2}

::: {.algo #alg-04-2 title="محاسبه‌ی تعداد shard پیشنهادی" src="src/rgw/driver/rados/rgw_reshard.cc :: RGWBucketReshard::calculate_preferred_shards، nearest_prime" complexity="O(log P) برای جست‌وجو در فهرست 304 عدد اول تا 1999"}
:::

```text
pseudocode
max_objs = rgw_max_objs_per_shard (100000) ; max_dyn = rgw_max_dynamic_shards (1999) ; min_dyn = 11
min_objs = min(10000, ceil(max_objs / 100))           # آستانه‌ی کاهش: 1000
if cur < max_dyn and objs > cur × max_objs: افزایش
elif cur > min_dyn and objs < cur × min_objs: کاهش   (اگر rgw_dynamic_resharding_may_reduce، با تأخیر)
else: کاری نکن
m = multisite ? 8 : 2
new = clamp(objs × m / max_objs, min_dyn, max_dyn) ; new = کوچک‌ترین عدد اول ≥ new در فهرست
new = min(max_dyn, max(new, min_dyn, min_layout_shards))
```

**مثال عددی.** bucket با 11 shard شروع می‌کند. فرض کنید هر 100000 شیء یک بار بررسی شود. در 1.2 میلیون شیء، شرط 1200000 > 11 × 100000 برقرار است. new = 1200000 × 2 / 100000 = 24 و نزدیک‌ترین عدد اول بزرگ‌تر یا مساوی 29 است. مسیر رشد در یک zone این است: 11 → 29 (1.2 میلیون) → 61 (3 میلیون) → 127 (6.2 میلیون) → 257 (12.8 میلیون) → 521 (25.8 میلیون) → 1049 (52.2 میلیون) → 1999 (105 میلیون). در multisite با ضریب 8 فقط سه reshard لازم است: 11 → 97 → 787 → 1999. هدف ضریب بزرگ‌تر کاهش تعداد reshardها است، چون هر reshard در multisite یک نسل تازه‌ی bilog می‌سازد و همگام‌سازی باید از آن عبور کند. کاهش هم ممکن است. اگر bucketی با 101 shard به 90000 شیء برسد، 90000 < 101 × 1000 است و پیشنهاد 11 shard داده می‌شود. پیش‌فرض `rgw_dynamic_resharding_reduction_wait` در main ‏120 ساعت است، تا bucketی که موقتاً خالی شده بلافاصله کوچک نشود.

![تعداد shard ایندکس برحسب تعداد شیء در bucket، روی محورهای لگاریتمی. آبی مسیر یک zone با ضریب 2 است و قرمز مسیر multisite با ضریب 8. هر پله یک reshard است و عدد کنار آن تعداد shard تازه (عدد اول) است. خط نقطه‌چین سقف 100000 شیء در هر shard است. هر بار که bucket از آن عبور کند، reshard صف می‌شود. سقف 1999 در هر دو مسیر به تعداد شیء متفاوتی می‌رسد](figures/ch04/f09_reshard.png){#fig-04-f09_reshard}

::: {.sim name="reshard"}
:::

## فهرست‌گیری مرتب: چند ورودی از هر shard؟ {#sec-04-10-3}

::: {.algo #alg-04-3 title="تعداد ورودی درخواستی از هر shard در ListObjects مرتب" src="src/rgw/driver/rados/rgw_rados.cc :: RGWRados::calc_ordered_bucket_list_per_shard، cls_bucket_list_ordered" complexity="هر صفحه O(s × k) ورودی از s shard و ادغام O(n log s)"}
:::

```text
pseudocode
per_shard(n, s) = max(8, 1 + ⌊n / s⌋ + sqrt(2 n ln s / s))     # تحلیل «توپ در سطل» Raab و Steger
k = per_shard(max_keys, shards)
از هر shard تا k ورودی بعد از marker بخوان (به‌صورت موازی)
ادغام مرتب ؛ اگر یک shard زودتر تمام شد و n ورودی نرسید: تلاش دوباره با k × 2^(expansion − 1) (حداکثر 1024 برابر)
```

**مثال عددی.** صفحه‌ی پیش‌فرض S3 هزار کلید است (max-keys = 1000). با 11 shard: ⌊1000 / 11⌋ = 90 و sqrt(2000 × ln 11 / 11) ≈ 20.9، پس k = 111 و کل ورودی‌های خوانده‌شده 1221 است، یعنی 22 درصد اضافه. با 101 shard: k = 1 + 9 + 9.6 ≈ 19 و کل 1919. با 1999 shard، ⌊1000 / 1999⌋ = 0 و ریشه حدود 2.8 است، اما حداقل 8 اعمال می‌شود و کل 15992 ورودی، یعنی 16 برابر نیاز، از 1999 شیء ایندکس خوانده می‌شود. هر shard هم یک فراخوانی cls جداگانه است. پس bucket با 1999 shard برای هر صفحه‌ی 1000 کلیدی 1999 عملیات cls به OSDها می‌فرستد. اگر برنامه فقط به فهرست نامرتب نیاز دارد (مثلاً پاک‌سازی یا پشتیبان‌گیری)، `allow-unordered=true` در API یا `--allow-unordered` در radosgw-admin این هزینه را حذف می‌کند.

![تعداد کل ورودی‌های ایندکسی که برای ساختن یک صفحه‌ی فهرست مرتب درخواست می‌شود، برحسب تعداد shard، برای max-keys برابر 1000 و 100. خط نقطه‌چین هم‌رنگ تعداد واقعی کلیدهای صفحه است. با shard کم، اضافه‌خوانی کم است. از جایی که n / s زیر 8 می‌رود، حداقل 8 غالب می‌شود، دو منحنی بر هم منطبق می‌شوند و هزینه با تعداد shard خطی بالا می‌رود. عددها فقط تلاش اول را نشان می‌دهند، پیش از گسترش ضریب](figures/ch04/f10_listing.png){#fig-04-f10_listing}

## نام شیءهای RADOS: head، tail و multipart {#sec-04-10-4}

::: {.algo #alg-04-4 title="چیدمان یک شیء S3 در RADOS" src="src/rgw/rgw_obj_manifest.cc :: RGWObjManifest::get_implicit_location؛ src/rgw/driver/rados/rgw_putobj_processor.cc :: AtomicObjectProcessor::prepare؛ src/rgw/driver/rados/rgw_obj_manifest.cc :: RGWObjManifest::generator::create_begin" complexity="O(size / stripe) شیء برای هر PUT"}
:::

```text
pseudocode
head_max = rgw_max_chunk_size (4 MiB)   # اگر placement داده‌ی inline دارد و tail در همان pool است، وگرنه 0
stripe   = rgw_obj_stripe_size (4 MiB، هم‌تراز با alignment pool)
prefix   = "." + rand_alnum(32) + "_"    (PUT عادی) ؛ name + "." + upload_id   (multipart)
location(part, stripe_no, ofs):
    part == 0 and ofs < head_max: شیء head = "<marker>_<name>"
    part == 0:                     ns shadow    "<marker>__shadow_" + prefix + stripe_no
    part > 0 and stripe_no == 0:   ns multipart "<marker>__multipart_" + prefix + "." + part
    part > 0:                      ns shadow    "<marker>__shadow_" + prefix + "." + part + "_" + stripe_no
```

**مثال عددی.** PUT یک فایل 10 MiB به نام `photo.jpg` در pool پیش‌فرض سه شیء RADOS می‌سازد. head با نام `<marker>_photo.jpg` چهار مگابایت اول داده را همراه xattrهای manifest، ACL و ETag نگه می‌دارد. دو شیء tail با نام‌های `<marker>__shadow_.<rand32>_1` (4 MiB) و `..._2` (2 MiB) بقیه را دارند. یک آپلود multipart با دو قطعه‌ی 10 مگابایتی برای `big.iso` این‌ها را می‌سازد: head بدون داده با manifest، و برای هر قطعه یک شیء `__multipart_big.iso.<upload>.N` با 4 MiB اول آن قطعه و دو stripe در ns shadow با نام‌های `big.iso.<upload>.N_1` و `.N_2`. کل یک شیء S3 بیست مگابایتی هفت شیء RADOS است. ETag چنین شیئی md5 الحاق md5 دودویی قطعه‌ها و پسوند «‎-2» است، نه md5 کل فایل. حذف شیء فوری فقط head را پاک می‌کند. tailها به صف GC (`radosgw-admin gc list`) می‌روند و بعد از `rgw_gc_obj_min_wait` پاک می‌شوند. به همین دلیل فضای pool پس از حذف انبوه بلافاصله آزاد نمی‌شود.

![بالا: یک PUT ساده‌ی 10 مگابایتی. head (زرد) چهار مگابایت اول و فراداده را دارد و دو stripe در namespace ‏shadow (آبی) با پیشوند تصادفی 32 نویسه‌ای بقیه را دارند. پایین: آپلود multipart با دو قطعه‌ی 10 مگابایتی. head بدون داده است و فقط manifest را دارد. هر قطعه یک شیء در namespace ‏multipart (قرمز) برای 4 مگابایت اول خود و دو stripe در namespace ‏shadow دارد. نام‌ها از get_implicit_location گرفته شده‌اند. marker و upload id نمادین هستند](figures/ch04/f11_manifest.png){#fig-04-f11_manifest}

# قابلیت‌های پیشرفته‌ی S3 در RGW {#sec-04-11}

## نسخه‌بندی و object lock {#sec-04-11-1}

با فعال کردن **versioning** روی bucket، هر بازنویسی یا حذف یک نسخه‌ی تازه می‌سازد و نسخه‌های قبلی قابل بازیابی‌اند. **object lock** یک گام جلوتر می‌رود: نسخه‌ها را برای مدت مشخص غیرقابل‌حذف و غیرقابل‌تغییر (WORM) می‌کند؛ قابلیتی کلیدی برای حفاظت پشتیبان‌ها در برابر باج‌افزار و الزامات قانونی نگه‌داری داده.

```bash
EP="--endpoint-url https://s3.example.com --profile ceph"
aws $EP s3api create-bucket --bucket vault --object-lock-enabled-for-bucket
aws $EP s3api put-object-lock-configuration --bucket vault \
  --object-lock-configuration '{"ObjectLockEnabled":"Enabled","Rule":{"DefaultRetention":{"Mode":"COMPLIANCE","Days":30}}}'
aws $EP s3 cp backup-2026-11-15.tar s3://vault/
aws $EP s3api list-object-versions --bucket vault
aws $EP s3api get-object-retention --bucket vault --key backup-2026-11-15.tar
```

| حالت | رفتار | چه کسی می‌تواند زودتر حذف کند؟ |
|---|---|---|
| GOVERNANCE | نسخه تا پایان مهلت قفل است | کاربری با مجوز `s3:BypassGovernanceRetention` |
| COMPLIANCE | نسخه تا پایان مهلت قفل است | هیچ کاربر S3ای، حتی مالک |
| Legal Hold | قفل بدون تاریخ پایان | تا وقتی برداشته نشود |

::: {.warn}
object lock در حالت COMPLIANCE از دید API S3 قطعی است، اما مدیر کلاستر با دسترسی `radosgw-admin` یا RADOS هنوز از نظر فنی می‌تواند داده را حذف کند. حفاظت واقعی در برابر مهاجمی که به اعتبارنامه‌ی مدیر کلاستر رسیده، نیازمند جداسازی دسترسی‌ها، پایش و نسخه‌ی خارج از سایت است. همچنین bucketی که با object lock ساخته شده را نمی‌توان بعداً بدون آن کرد؛ مدت پیش‌فرض را با دقت انتخاب کنید.
:::

## lifecycle، storage class و placement {#sec-04-11-2}

**placement target** تعیین می‌کند داده و index یک bucket در کدام poolها باشند. هر placement می‌تواند چند **storage class** داشته باشد که هر کدام به pool داده‌ی متفاوتی اشاره می‌کند. قاعده‌های **lifecycle** اشیاء را پس از مدتی به کلاس دیگر منتقل یا حذف می‌کنند.

![placement و storage class: داده‌ی تازه در کلاس STANDARD و پس از مدتی با lifecycle به کلاس سرد EC یا ذخیره‌سازی ابری بیرونی منتقل می‌شود](figures/ch04/f05_placement.png){#fig-04-f05_placement}

```bash
# تعریف کلاس COLD در zonegroup و zone پیش‌فرض
radosgw-admin zonegroup placement add --rgw-zonegroup default \
  --placement-id default-placement --storage-class COLD
radosgw-admin zone placement add --rgw-zone default \
  --placement-id default-placement --storage-class COLD \
  --data-pool default.rgw.cold.data --compression lz4
radosgw-admin period update --commit     # فقط اگر realm تعریف شده باشد
```

```json
{"Rules":[{"ID":"tiering","Status":"Enabled","Filter":{"Prefix":"logs/"},
  "Transitions":[{"Days":30,"StorageClass":"COLD"}],
  "Expiration":{"Days":365},
  "AbortIncompleteMultipartUpload":{"DaysAfterInitiation":7}}]}
```

```bash
aws $EP s3api put-bucket-lifecycle-configuration --bucket logs-bucket --lifecycle-configuration file://lc.json
radosgw-admin lc list
radosgw-admin lc process --bucket logs-bucket    # اجرای دستی برای آزمایش
```

::: {.tip}
در آزمایشگاه برای دیدن اثر lifecycle بدون صبر چندروزه، `rgw_lc_debug_interval` را مثلاً ۶۰ بگذارید تا هر «روز» lifecycle شصت ثانیه حساب شود. این گزینه را هرگز در production روشن نگذارید.
:::

در نسخه‌های جدید، lifecycle می‌تواند اشیاء را به یک ذخیره‌سازی ابری سازگار با S3 هم منتقل کند (**cloud transition**) و در Umbrella بازگرداندن از Glacier یا نوار (cloud restore) با ابزارهای مدیریتی و اعلان رویداد کامل‌تر شده است.

## سیاست bucket و IAM {#sec-04-11-3}

RGW زبان سیاست AWS را پشتیبانی می‌کند. نمونه‌ی زیر به کاربر `ci-bot` اجازه می‌دهد فقط در پیشوند `artifacts/` بنویسد:

```json
{"Version":"2012-10-17","Statement":[{
  "Effect":"Allow",
  "Principal":{"AWS":["arn:aws:iam:::user/ci-bot"]},
  "Action":["s3:PutObject","s3:GetObject"],
  "Resource":["arn:aws:s3:::builds/artifacts/*"]}]}
```

```bash
aws $EP s3api put-bucket-policy --bucket builds --policy file://policy.json
```

با account (از Squid) می‌توان همین سیاست‌ها را روی کاربران و گروه‌ها هم با APIهای IAM گذاشت و از STS برای اعتبارنامه‌ی موقت و AssumeRoleWithWebIdentity (OIDC) استفاده کرد. ترتیب ارزیابی سیاست‌ها، STS، Block Public Access و یک فهرست مقاوم‌سازی در [پیوست ی: امنیت RGW](#appK) آمده‌اند.

## رمزنگاری سمت سرور {#sec-04-11-4}

RGW از SSE-C (کلید از کلاینت)، SSE-KMS (کلید از Vault یا KMIP یا Barbican) و SSE-S3 پشتیبانی می‌کند. رمزنگاری AES-256-GCM از Tentacle 20.2.5 (و در Umbrella) آمده است و گزینه‌ی `rgw_crypt_sse_algorithm` الگوریتم اشیای تازه را تعیین می‌کند؛ پیش‌فرض آن در Tentacle و Umbrella هنوز `aes-256-cbc` است و شیء موجود همیشه با الگوریتمی که در فراداده‌اش ثبت شده خوانده می‌شود. RGWهای قدیمی‌تر از 20.2.5 شیء GCM را نمی‌توانند رمزگشایی کنند، پس در multisite تا وقتی همه‌ی zoneها ارتقا نیافته‌اند GCM را روشن نکنید. در Umbrella، CopyObject برای اشیای رمزشده هم کار می‌کند؛ از Umbrella 21.2.1 (و در راه روی شاخه‌ی `tentacle` برای 20.2.6 و روی `main`)، `PutBucketEncryption` از `BlockedEncryptionTypes` برای مسدود کردن بارگذاری‌های تازه با `SSE-C` پشتیبانی می‌کند (با `403 AccessDenied`، در حالی که اشیای SSE-C موجود همچنان خواندنی می‌مانند) و گزینه‌ی `rgw_s3_block_sse_c_by_default` این محدودیت را روی bucketهای تازه روشن می‌کند. (در راه، روی شاخه‌ی `tentacle` برای 20.2.6 و روی `main`: CopyObject رمزنگاری پیش‌فرض bucket مقصد را هم اعمال می‌کند و کپی شیء روی خودش را وقتی نوع، کلید یا الگوریتم رمزنگاری عوض شود می‌پذیرد؛ پس شیء نوشته‌شده با `aes-256-cbc` را می‌توان پس از تغییر `rgw_crypt_sse_algorithm` به `aes-256-gcm` در جا دوباره رمزنگاری کرد. روی شاخه‌ی `main` برای نسخه‌ی بعدی، پیش‌فرض `rgw_crypt_sse_algorithm` هم به `aes-256-gcm` تغییر کرده است.)

::: {.warn}
SSE-C و SSE-KMS فقط روی اتصال HTTPS مجازند. اگر TLS را در load balancer پایان می‌دهید، به RGW بگویید درخواست‌ها امن رسیده‌اند (`rgw_trust_forwarded_https = true`) و فقط وقتی این را روشن کنید که مطمئنید load balancer همیشه این هدر را خودش تنظیم یا پاک می‌کند.
:::

## اعلان رویداد و لاگ bucket {#sec-04-11-5}

RGW می‌تواند رویدادهایی مثل ساخت یا حذف شیء را به Kafka، AMQP (RabbitMQ) یا HTTP بفرستد؛ پایه‌ای برای پردازش رویدادمحور (مثلاً تولید thumbnail پس از آپلود عکس):

```bash
aws $EP sns create-topic --name uploads \
  --attributes '{"push-endpoint":"kafka://kafka.example.com:9092","persistent":"true"}'
aws $EP s3api put-bucket-notification-configuration --bucket photos \
  --notification-configuration '{"TopicConfigurations":[{"Id":"n1","TopicArn":"arn:aws:sns:default::uploads","Events":["s3:ObjectCreated:*"]}]}'
```

**Bucket logging** (ثبت درخواست‌های هر bucket در bucket دیگر) طبق مستندات از Tentacle اضافه شده و در Umbrella حالت journal، پشتیبانی از pool EC و دستورهای مدیریتی گرفته است.

## Nextcloud روی RGW {#sec-04-11-6}

Nextcloud به دو شکل می‌تواند از RGW استفاده کند و راهنمای مدیریت آن (در زمان نگارش، Nextcloud 36) این دو را متفاوت می‌بیند:

- **Primary storage:** همه‌ی فایل‌های کاربران به یک bucket (یا مجموعه‌ای از bucketها) می‌روند. Nextcloud به دسترسی انحصاری به bucket نیاز دارد؛ نام فایل‌ها، پوشه‌ها و دیگر فراداده فقط در پایگاه‌داده‌ی Nextcloud است و bucket محتوا را با شناسه‌های داخلی نگه می‌دارد. این شیوه معمولاً سریع‌تر است، ولی فایل‌ها از بیرون Nextcloud خواندنی نیستند و پشتیبان‌گیری باید پایگاه‌داده و bucket را با هم پوشش دهد. راهنما هشدار می‌دهد که بردن یک نمونه‌ی موجود به object store همه‌ی فایل‌های موجود آن را دسترس‌ناپذیر می‌کند، پس پیش از ورود نخستین کاربر تصمیم بگیرید.
- **External storage:** یک bucket موجود از راه برنامه‌ی External Storage به شکل یک پوشه mount می‌شود. اشیا نام خود را نگه می‌دارند و برای کلاینت‌های S3 دیگر هم قابل استفاده می‌مانند، به بهای سرعت کمتر.

یک کاربر RGW اختصاصی (و یک سهمیه، مانند بخش «سهمیه و محدودیت نرخ» در بالا) آماده کنید و سپس object store را به `config.php` بیفزایید:

```text
'objectstore' => [
    'class' => '\\OC\\Files\\ObjectStore\\S3',
    'arguments' => [
        'bucket' => 'nextcloud-data',
        'hostname' => 's3.example.com',
        'port' => 443,
        'use_ssl' => true,
        'use_path_style' => true,
        'key' => 'ACCESS_KEY',
        'secret' => 'SECRET_KEY',
    ],
],
```

- **hostname** نقطه‌ی پایانی عمومی RGW است، نه نامی که نام bucket در آن آمده باشد. با `use_path_style` برابر true، Nextcloud درخواست را به شکل `https://s3.example.com/bucket/...` می‌فرستد که بدون DNS wildcard کار می‌کند. برای درخواست‌های virtual-host (پیش‌فرض، یعنی `use_path_style` برابر false)، RGW به `rgw_dns_name` یا نام‌های میزبان zonegroup، DNS wildcard و گواهی wildcard نیاز دارد (بخش «DNS و دسترسی virtual-host» در بالا).
- **نام bucket** حتی روی RGW باید از قواعد نام‌گذاری AWS پیروی کند؛ بدون زیرخط.
- **فایل‌های بزرگ** بالاتر از `putSizeLimit` (به‌طور پیش‌فرض 100 MiB) به شکل multipart upload و در بخش‌هایی به اندازه‌ی `uploadPartSize` (به‌طور پیش‌فرض 500 MiB) و حداکثر `concurrency` (۵) بخش هم‌زمان بالا می‌روند. اگر Nextcloud وسط کار قطع شود، بارگذاری‌های ناتمام باقی می‌مانند، پس یک قاعده‌ی lifecycle از نوع `AbortIncompleteMultipartUpload` روی bucket بگذارید (بخش «lifecycle، storage class و placement» در بالا).
- **multibucket** کاربران را روی `num_buckets` bucket پخش می‌کند. نگاشت کاربر به bucket هنگام ساخت کاربر ثابت می‌شود، پس تغییر تعداد فقط روی کاربران تازه اثر دارد.

مرورگرها و کلاینت‌های همگام‌سازی فقط با Nextcloud حرف می‌زنند و هرگز مستقیم با RGW، پس این راه‌اندازی به قاعده‌ی CORS روی bucket نیاز ندارد. External storage همین مقدارها را در فرم خود می‌خواهد: bucket، key، secret، Hostname و گزینه‌ی Enable Path Style.

## ویدیوی درخواستی: HLS و DASH از RGW {#sec-04-11-7}

HLS و DASH یک ویدیو را به قطعه‌های کوتاه تقسیم می‌کنند و آن‌ها را در یک manifest متنی شرح می‌دهند: یک playlist با پسوند `.m3u8` برای HLS (RFC 8216) و یک فایل `.mpd` برای DASH. پخش‌کننده manifest و سپس قطعه‌ها را با درخواست‌های ساده‌ی HTTP GET می‌گیرد، پس RGW می‌تواند آن‌ها را مانند هر شیء دیگری ارائه کند. کدگذاری و بسته‌بندی بیرون از Ceph انجام می‌شود؛ RGW نتیجه را نگه می‌دارد و ارائه می‌کند.

**Content-Type.** RGW همان Content-Type را برمی‌گرداند که هنگام بارگذاری شیء ذخیره شده است. RFC 8216 برای playlistهای HLS نوع `application/vnd.apple.mpegurl` یا `audio/mpegurl` را لازم می‌داند و نوع IANA برای MPD در DASH برابر `application/dash+xml` است. هنگام بارگذاری آن‌ها را صریح تعیین کنید:

```bash
aws $EP s3 cp master.m3u8 s3://vod/movies/m1001/master.m3u8 \
  --content-type application/vnd.apple.mpegurl --cache-control "max-age=60"
aws $EP s3 cp manifest.mpd s3://vod/movies/m1001/manifest.mpd --content-type application/dash+xml
aws $EP s3 sync ./segments s3://vod/movies/m1001/ --cache-control "max-age=86400"
```

**دسترسی خواندن.** یک presigned URL فقط یک شیء را مجاز می‌کند، پس با playlistی که به صدها قطعه ارجاع می‌دهد جور نیست. الگوی رایج، خواندن ناشناس روی یک پیشوند است (RGW درخواست‌های احرازنشده را از کاربر anonymous می‌داند) با یک bucket policy که فقط `s3:GetObject` را می‌دهد:

```json
{"Version":"2012-10-17","Statement":[{
  "Effect":"Allow","Principal":{"AWS":["*"]},
  "Action":["s3:GetObject"],
  "Resource":["arn:aws:s3:::vod/movies/*"]}]}
```

::: {.warn}
bucket عمومی برای همه‌ی کسانی که به endpoint دسترسی دارند عمومی است. فقط `s3:GetObject` را بدهید، هرگز `s3:ListBucket` یا هیچ کنش نوشتنی را، `Resource` را به پیشوند منتشرشده محدود کنید و فایل‌های منبع و پیش‌نویس‌ها را در یک bucket خصوصی جدا نگه دارید. RGW تنظیم‌های `PublicAccessBlock` در سطح bucket و account را پشتیبانی می‌کند؛ آن را برای همه‌ی bucketها و accountهای دیگر روشن کنید تا یک policy اشتباه در جای دیگر داده‌ای را آشکار نکند. اگر محتوا نباید عمومی باشد، یک CDN یا proxy با احراز هویت جلوی یک bucket خصوصی بگذارید.
:::

**CORS.** وقتی صفحه‌ی پخش‌کننده (hls.js، dash.js و پخش‌کننده‌های مشابه از fetch یا XHR استفاده می‌کنند) از originی جز endpoint در RGW بارگذاری می‌شود، مرورگر به یک قاعده‌ی CORS روی bucket نیاز دارد. RGW رابط CORS برای bucket در S3 را پیاده کرده است (`PutBucketCors`، تا `rgw_cors_rules_max_num` قاعده که پیش‌فرض آن ۱۰۰ است):

```json
{"CORSRules":[{"AllowedOrigins":["https://www.example.com"],
  "AllowedMethods":["GET","HEAD"],"AllowedHeaders":["Range"],
  "ExposeHeaders":["Content-Length","Content-Range","ETag"],"MaxAgeSeconds":3600}]}
```

```bash
aws $EP s3api put-bucket-cors --bucket vod --cors-configuration file://cors.json
```

**CDN.** در مقیاس بزرگ یک CDN یا cache جلوی RGW بگذارید تا خواندن‌های تکراری قطعه‌ها را جذب کند؛ مقدارهای `Cache-Control` که هنگام بارگذاری تعیین شدند، به manifestها عمر کوتاه و به قطعه‌ها، که پس از بسته‌بندی تغییر نمی‌کنند، عمر بلند می‌دهند. جداسازی خواندن و نوشتن که پیش‌تر در همین فصل آمد می‌تواند بارگذاری‌های بسته‌بندی را از gatewayهایی که به بینندگان سرویس می‌دهند دور نگه دارد.

**قطعه‌های کهنه.** پنجره‌های time-shift، ضبط‌های live-to-VOD و کدگذاری‌های آزمایشی قطعه‌هایی بر جا می‌گذارند که کسی پخششان نمی‌کند. یک قاعده‌ی lifecycle روی پیشوند آن‌ها، همراه با بارگذاری‌های multipart ناتمام، آن‌ها را پاک می‌کند (بخش «lifecycle، storage class و placement» در بالا):

```json
{"Rules":[{"ID":"live-window","Status":"Enabled","Filter":{"Prefix":"live/"},
  "Expiration":{"Days":2},
  "AbortIncompleteMultipartUpload":{"DaysAfterInitiation":1}}]}
```

lifecycle بر حسب روز می‌شمارد و فقط درون `rgw_lifecycle_work_time` (به‌طور پیش‌فرض 00:00 تا 06:00) اجرا می‌شود، پس ابزار پاک‌سازی است و نه انقضای دقیق؛ پنجره‌ی زنده‌ای که با دقیقه سنجیده می‌شود باید با پاک کردن قطعه‌های قدیمی به دست خود packager مدیریت شود.

# عملیات روزمره‌ی RGW {#sec-04-12}

## دستورهای پرکاربرد {#sec-04-12-1}

```bash
radosgw-admin bucket list
radosgw-admin bucket stats --bucket=photos
radosgw-admin bucket limit check            # shardهای نزدیک آستانه
radosgw-admin reshard list
radosgw-admin reshard add --bucket=photos --num-shards=101
radosgw-admin gc list --include-all | head
radosgw-admin gc process
radosgw-admin usage show --uid=alice --start-date=2026-11-01
radosgw-admin bucket check --bucket=photos --check-objects --fix
```

::: {.deep}
حذف شیء در RGW فوری فضا آزاد نمی‌کند. head object حذف می‌شود اما اشیای tail به **garbage collector** سپرده می‌شوند و پس از `rgw_gc_obj_min_wait` (پیش‌فرض دو ساعت) پاک می‌شوند. اگر حذف انبوه انجام دادید و `ceph df` تغییری نکرد، صف gc را ببینید. در کلاسترهای پرتراکنش ممکن است نیاز باشد پارامترهای `rgw_gc_max_concurrent_io` و `rgw_gc_processor_period` را تنظیم کنید.
:::

## عیب‌یابی {#sec-04-12-2}

::: {.debug}
نشانه‌ها و راه بررسی:

خطای `SignatureDoesNotMatch`: اختلاف ساعت کلاینت و سرور بیش از ۱۵ دقیقه، یا load balancer که هدر Host را تغییر می‌دهد، یا path-style در برابر virtual-host اشتباه.

خطای `NoSuchBucket` با وجود bucket: کلاینت virtual-host استفاده می‌کند ولی `rgw_dns_name` یا hostnames در zonegroup تنظیم نشده و RGW نام bucket را از Host تشخیص نمی‌دهد.

فهرست‌گیری بسیار کند: index روی HDD، bucket بدون shard کافی، یا میلیون‌ها نسخه‌ی حذف‌شده در bucket نسخه‌بندی‌شده.

هشدار `LARGE_OMAP_OBJECTS`: shardهای index بزرگ؛ با `radosgw-admin bucket limit check` bucket مقصر را پیدا کنید.

برای دیدن جزئیات یک درخواست، موقتاً `debug_rgw` را بالا ببرید: `ceph config set client.rgw debug_rgw 20` و پس از بازتولید مشکل، برگردانید.
:::

## API مدیریتی REST (Admin Ops) {#sec-04-12-3}

`radosgw-admin` مستقیم با RADOS حرف می‌زند؛ پس روی ماشینی که اجرا می‌شود به کلید cephx و پیکربندی کلاستر نیاز دارد. RGW بیشتر همین عملیات کاربر، bucket، سهمیه و مصرف را از راه HTTP هم ارائه می‌کند، زیر مسیری که `rgw_admin_entry` تعیین می‌کند (پیش‌فرض `admin`) و با امضایی دقیقاً مثل یک درخواست S3. وقتی یک پورتال سلف‌سرویس، یک سامانه‌ی صورت‌حساب یا یک کار خودکار باید کاربران و سهمیه‌ها را بدون کلید cephx و بدون دسترسی به شبکه‌ی کلاستر مدیریت کند، از این API استفاده کنید. CLI را برای کارهای تعمیری (بررسی index، reshard، gc، multisite) و ساختن نخستین کاربر مدیر نگه دارید. `rgw_admin_entry` را روی `admin` باقی بگذارید، چون تکثیر multisite به همین مقدار وابسته است.

دسترسی با caps کاربر کنترل می‌شود، نه با bucket policy. مستندات cap لازم برای هر عملیات را نام برده است: `info=read`، `usage=read` یا `write`، `users=read` یا `write` (یا گزینه‌ی محدودتر `user-info-without-keys=read`)، `buckets=read` یا `write` و `accounts=read` یا `write`. به کاربر خودکارسازی فقط همان چیزی را بدهید که لازم دارد:

```bash
radosgw-admin user create --uid=portal --display-name="Self-service portal"
radosgw-admin caps add --uid=portal --caps="users=*;buckets=read"
radosgw-admin user info --uid=portal | jq .caps
```

هر کلاینت S3 که SigV4 را پشتیبانی کند می‌تواند درخواست را امضا کند. curl (نسخه‌ی ۷٫۷۵ به بعد) این کار را با `--aws-sigv4` انجام می‌دهد؛ RGW امضا را با region درج‌شده در credential scope خود درخواست محاسبه می‌کند، پس نام zonegroup انتخاب طبیعی است:

```bash
EP=https://s3.example.com
SIG="aws:amz:default:s3"                # provider:service-prefix:region:service
AUTH="$PORTAL_ACCESS_KEY:$PORTAL_SECRET_KEY"

# اطلاعات کاربر (users=read)
curl -s --aws-sigv4 "$SIG" --user "$AUTH" "$EP/admin/user?format=json&uid=alice" | jq .

# bucketهای یک کاربر همراه با آمار (buckets=read)
curl -s --aws-sigv4 "$SIG" --user "$AUTH" "$EP/admin/bucket?format=json&uid=alice&stats=true" | jq '.[].bucket'

# تنظیم سهمیه‌ی کاربر (users=write): بخوانید، تغییر دهید، برگردانید
curl -s --aws-sigv4 "$SIG" --user "$AUTH" "$EP/admin/user?quota&uid=alice&quota-type=user" \
  | jq '.enabled = true | .max_size = 107374182400' > quota.json   # مثال: ۱۰۰ گیبی‌بایت
curl -s --aws-sigv4 "$SIG" --user "$AUTH" -X PUT --data-binary @quota.json \
  "$EP/admin/user?quota&uid=alice&quota-type=user"
```

بدنه‌ی سهمیه همان JSONی است که خواندن برمی‌گرداند (`enabled`، `check_on_raw`، `max_size`، `max_size_kb`، `max_objects`)؛ پس به‌جای ساختن دستی آن، بخوانید، تغییر دهید و برگردانید. خطاها به شکل `AccessDenied` (۴۰۳) برای cap ناکافی و `NoSuchUser`، `NoSuchBucket` یا `NoSuchKey` (۴۰۴) برمی‌گردند. برای برنامه‌های بزرگ‌تر، مستندات کتابخانه‌هایی مانند `go-ceph` (Go) و `rgwadmin` (Python) را فهرست کرده است.

به نحوه‌ی کدگذاری مقدارهای query دقت کنید. تا یک اصلاح تازه روی شاخه‌ی main (در راه، برای نسخه‌ی پس از Umbrella)، RGW پارامترهای query درخواست‌های Admin Ops را دو بار url-decode می‌کرد: `+` کدگذاری‌شده به فاصله تبدیل می‌شد و `%25XX` به بایت `0xXX`، به‌طوری که `uid=tes%2574id` به کاربر `testid` می‌رسید. پس از اصلاح، مقدار یک بار decode می‌شود، همان‌طور که هر کتابخانه‌ی کلاینت انتظار دارد. اگر در نسخه‌ای قدیمی‌تر باید کاربر یا کلیدی را مدیریت کنید که نام یا رازش `+` یا `%` دارد، پس از نوشتن، شیء را دوباره بخوانید.

::: {.warn}
کاربری که `users=write` دارد می‌تواند برای هر کاربری، از جمله خودش، کلید بسازد؛ پس کلیدهای او را مثل گذرواژه‌ی مدیر نگه دارید: در یک مخزن رازها، با کاربر جداگانه برای پورتال، و فقط روی TLS. عملیات مصرف (usage) فقط وقتی داده برمی‌گرداند که `rgw_enable_usage_log` فعال باشد.
:::

# تکمیلی و به‌روز {#sec-04-13}

- **ingress و certmgr در cephadm:** load balancer و گواهی‌ها حالا بخشی از ارکستراتورند.
- **account و IAM (Squid به بعد):** مدیریت سلف‌سرویس کاربران، گروه‌ها، نقش‌ها و سیاست‌ها؛ در Umbrella GetAccountSummary، PublicAccessBlock در سطح account، APIهای مدیریتی سهمیه‌ی account و S3 Object Ownership (غیرفعال‌سازی ACL) اضافه شده‌اند.
- **S3 GetObjectAttributes** در Tentacle اضافه شده و برای سازگاری با AWS، زمان LastModified به ثانیه گرد می‌شود.
- **dedup کامل اشیاء** در Umbrella به‌صورت پیش‌نمایش فنی آمده است.
- **cache D4N مبتنی بر Redis** در حال توسعه است.
- **اسکریپت Lua:** RGW اجازه می‌دهد در مراحل مختلف پردازش درخواست، اسکریپت Lua اجرا شود (مثلاً برای لاگ سفارشی یا تغییر رفتار)؛ Umbrella hook جدید `postAuth` را اضافه کرده است.

# جمع‌بندی و مرور {#sec-04-14}

## خلاصه‌ی فصل {#sec-04-14-1}

::: {.summary title="نکته‌های کلیدی"}

- RGW سرور HTTP بدون حالت است که S3 و Swift را روی RADOS پیاده می‌کند؛ با cephadm و سرویس ingress به‌سادگی مقیاس افقی می‌گیرد.
- هر شیء S3 یک head object، تعدادی tail و یک ورودی در index bucket دارد؛ index باید روی SSD و تکثیری باشد.
- کاربر، subuser، tenant و account سطوح مختلف هویت و چندمستأجری‌اند؛ برای طراحی تازه account را در نظر بگیرید.
- virtual-host نیازمند DNS wildcard، `rgw_dns_name` و گواهی wildcard است.
- Keystone و S3A اتصال RGW به OpenStack و اکوسیستم داده را ممکن می‌کنند.
- versioning، object lock، lifecycle، storage class، سیاست‌ها، SSE و اعلان رویداد RGW را به یک سرویس S3 کامل تبدیل کرده‌اند.

:::

## اشتباهات رایج {#sec-04-14-2}

- pool index روی HDD یا EC.
- اجرای یک نمونه‌ی RGW بدون load balancer.
- فراموش کردن lifecycle برای بارگذاری‌های چندبخشی نیمه‌کاره.
- انتظار آزاد شدن فوری فضا پس از حذف (بی‌اطلاعی از gc).
- ساخت bucket با object lock در حالت COMPLIANCE با مدت طولانی برای آزمایش.
- اختلاف ساعت بین کلاینت‌ها و RGW.

## تمرین عملی {#sec-04-14-3}

1. RGW را با دو نمونه و یک سرویس ingress مستقر کنید و با متوقف کردن یک نمونه نشان دهید سرویس قطع نمی‌شود.
2. یک کاربر با سهمیه‌ی ۱ گیگابایت بسازید و رفتار RGW را هنگام عبور از سهمیه ببینید.
3. یک bucket با versioning بسازید، فایلی را سه بار بازنویسی و سپس حذف کنید و با `list-object-versions` همه‌ی نسخه‌ها و delete marker را ببینید. نسخه‌ی دوم را بازیابی کنید.
4. یک storage class سرد روی pool EC بسازید و با lifecycle و `rgw_lc_debug_interval` انتقال اشیاء را در آزمایشگاه مشاهده کنید.
5. ۱۰۰٬۰۰۰ شیء کوچک در یک bucket بنویسید (مثلاً با `s3-benchmark` یا یک اسکریپت موازی) و با `bucket limit check` و `reshard list` رفتار resharding پویا را ببینید.

## پرسش‌های مرور {#sec-04-14-4}

1. چرا RGW را «بدون حالت» می‌نامیم و این چه اثری بر طراحی دسترس‌پذیری بالا دارد؟
2. یک شیء S3 بیست‌مگابایتی در RADOS به چه اشیایی تبدیل می‌شود؟
3. چرا pool index نباید EC یا روی HDD باشد؟
4. resharding پویا چه مشکلی را حل می‌کند و آستانه‌ی پیش‌فرض آن چیست؟
5. تفاوت tenant و account چیست؟
6. برای دسترسی virtual-hosted-style چه پیکربندی‌هایی لازم است؟
7. دو حالت GOVERNANCE و COMPLIANCE در object lock چه فرقی دارند؟
8. چرا پس از حذف انبوه اشیاء، فضای کلاستر فوراً آزاد نمی‌شود؟
9. گزینه‌ی `rgw_s3_auth_use_keystone` چه امکانی فراهم می‌کند؟
10. چرا S3A committers برای Spark روی RGW مهم‌اند؟

## منابع این فصل {#sec-04-14-5}

- مستندات Ceph — Ceph Object Gateway: https://docs.ceph.com/en/latest/radosgw/
- مستندات cephadm — سرویس RGW و ingress: https://docs.ceph.com/en/latest/cephadm/services/rgw/
- مستندات Ceph — مدیریت RGW با radosgw-admin: https://docs.ceph.com/en/latest/radosgw/admin/
- مستندات Ceph — Admin Operations API: https://docs.ceph.com/en/latest/radosgw/adminops/
- مستندات Ceph — User Accounts: https://docs.ceph.com/en/latest/radosgw/account/
- مستندات Ceph — یکپارچه‌سازی Keystone: https://docs.ceph.com/en/latest/radosgw/keystone/
- مستندات Ceph — placement و storage class: https://docs.ceph.com/en/latest/radosgw/placement/
- مستندات Ceph — resharding پویا: https://docs.ceph.com/en/latest/radosgw/dynamicresharding/
- مستندات Ceph — اعلان رویداد bucket: https://docs.ceph.com/en/latest/radosgw/notifications/
- مستندات Ceph — رمزنگاری سمت سرور: https://docs.ceph.com/en/latest/radosgw/encryption/
- مستندات Ceph — سازگاری API S3: https://docs.ceph.com/en/latest/radosgw/s3/
- مستندات Apache Hadoop — کانکتور S3A: https://hadoop.apache.org/docs/stable/hadoop-aws/tools/hadoop-aws/index.html
- مستندات AWS — S3 Object Lock: https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html
- راهنمای پیکربندی HAProxy 3.2: https://docs.haproxy.org/3.2/configuration.html
- مستندات Ceph — Multi-site: https://docs.ceph.com/en/latest/radosgw/multisite/
- قالب ingress در cephadm (ceph/ceph, LGPL — src/pybind/mgr/cephadm/templates/services/ingress/haproxy.cfg.j2): https://github.com/ceph/ceph/blob/main/src/pybind/mgr/cephadm/templates/services/ingress/haproxy.cfg.j2
- Nextcloud Administration Manual — Configuring Object Storage as Primary Storage: https://docs.nextcloud.com/server/latest/admin_manual/configuration_files/primary_storage.html
- Nextcloud Administration Manual — External Storage, Amazon S3: https://docs.nextcloud.com/server/latest/admin_manual/configuration_files/external_storage/amazons3.html
- RFC 8216 — HTTP Live Streaming (playlist media types): https://www.rfc-editor.org/rfc/rfc8216
- IANA media type application/dash+xml: https://www.iana.org/assignments/media-types/application/dash+xml
- Ceph documentation — RGW S3 authentication and anonymous requests: https://docs.ceph.com/en/latest/radosgw/s3/authentication/
