# -*- coding: utf-8 -*-
"""اختبار نظامي شامل للواجهة البرمجية (من دون المتصفح)."""
import io
import json
import urllib.request
import urllib.error
from seed import UNIFIED_PASSWORD

BASE = 'http://127.0.0.1:8100'


def req(url: str, data=None, headers=None):
    r = urllib.request.Request(url, data=data, headers=headers or {})
    try:
        return json.loads(urllib.request.urlopen(r, timeout=15).read())
    except urllib.error.HTTPError as e:
        return {'ERROR': e.read().decode()[:300]}


def jpost(url, payload):
    return req(url, json.dumps(payload).encode(),
               {'Content-Type': 'application/json'})


# 1) دخول جهة
tok = jpost(BASE + '/api/login', {"username": "it", "password": UNIFIED_PASSWORD})['token']
print('1) دخول جهة ناجح، طول الرمز:', len(tok))

# 2) كلمة مرور خاطئة -> رفض
print('2) كلمة مرور خاطئة:', jpost(BASE + '/api/login',
      {"username": "it", "password": "xxx"}))

# 3) معايير الجهة
me = req(BASE + '/api/me?token=' + tok)
stds = req(BASE + '/api/my/standards?token=' + tok)
print('3) المسجل:', me, '| عدد المعايير:', len(stds['standards']),
      '| التقدم:', stds['progress'])
print('   الرموز:', [s['code'] for s in stds['standards']])

# 4) رفع ملف فحص حقيقي (Word) لبند الامتحانات والتقييم C2
boundary = 'XZUBOUNDARY123'
path = (r'C:\Users\Dell\Music\ISOSOFT'
        r'\نموذج فحص التدقيق الداخلي كليات جديد'
        r'-تكنولوجيا المعلومات - Copy.docx')
buf = io.BytesIO()


def part(name, val, fn=None, ct=None):
    if fn:
        buf.write(('--%s\r\n' % boundary).encode())
        buf.write(('Content-Disposition: form-data; name="%s"; filename="%s"\r\n'
                   % (name, fn)).encode())
        buf.write(('Content-Type: %s\r\n\r\n' % ct).encode())
        buf.write(val if isinstance(val, bytes) else val.encode())
        buf.write(b'\r\n')
    else:
        buf.write(('--%s\r\n' % boundary).encode())
        buf.write(('Content-Disposition: form-data; name="%s"\r\n\r\n%s' %
                   (name, val)).encode())
        buf.write(b'\r\n')


part('token', tok)
part('file', open(path, 'rb').read(), 'fahs-C2.docx',
     'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
buf.write(('--%s--' % boundary).encode())

c2 = next(s for s in stds['standards'] if s['code'] == 'C2')
r = urllib.request.Request(
    BASE + '/api/upload/%d' % c2['id'],
    data=buf.getvalue(),
    headers={'Content-Type': 'multipart/form-data; boundary=%s' % boundary})
res = json.loads(urllib.request.urlopen(r, timeout=60).read())
print('4) نتيجة رفع C2:', json.dumps(res['result'], ensure_ascii=False))

# 5) دخول شعبة الإيزو + لوحة الجهات
admtok = jpost(BASE + '/api/login', {"username": "iso", "password": UNIFIED_PASSWORD})['token']
units = req(BASE + '/api/admin/units?token=' + admtok)
print('5) لوحة شعبة الإيزو:')
for u in units:
    print('   ', u['username'], '| معايير:', u['standards'],
          '| تقدم:', u['progress'], '|', u['counts'])

# 6) تقييم لمادة حساسة: قبل القبول، أدمن أدأه وحكم
it = next(u for u in units if u['username'] == 'it')
rep = urllib.request.urlopen(
    BASE + '/api/admin/report/%d?token=%s' % (it['id'], admtok),
    timeout=15).read().decode()
print('6) تقرير مطابقة HTML — طوله:', len(rep),
      '| فيه "مطابق":', 'مطابق' in rep, '| فيه نسبة:', '%' in rep)

# 7) تغذية راجعة من الادمن
det = req(BASE + '/api/admin/unit/%d' % it['id'] + '?token=' + admtok)
with_hist = [s for s in det['standards'] if s['history']]
fb = None
if with_hist:
    sid = with_hist[0]['history'][0]['id']
    import urllib.parse
    msg = urllib.parse.quote('برجي إرفاق قرار الاعتماد مع النسخة النهائية.')
    fb = jpost(BASE + '/api/admin/feedback?token=%s&submission_id=%d&message=%s' % (
        admtok, sid, msg), None)
print('7) تغذية راجعة:', fb)
unit_std = req(BASE + '/api/my/standards?token=' + tok)
fb0 = next((s for s in unit_std['standards']
            if with_hist and s['id'] == with_hist[0]['id']), None)
print('8) الجهة تشوف التغذية:', fb0['feedbacks'] if fb0 else '—')
