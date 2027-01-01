"""Small Playwright adapter for declared static shell resources.

Run in a dedicated local test browser context. Call only when it is offline.
No routing, cache disabling, requests, worker activation or page injection.
Observes page traffic for the reload itself, not diagnostic fetches afterward.
"""
import hashlib
import re

LIMIT = 8 * 1024 * 1024
RESOURCE_TYPES = {'document', 'script', 'stylesheet'}


def capture_offline_navigation(page, origin, manifest):
    expected = {origin + a['path'] for a in manifest['assets']
                if a['path'] != manifest['worker']}
    entry = origin + manifest['entry']
    records, tracked, errors = [], {}, []
    trace = {'entryURL': entry, 'offline': False, 'captureComplete': False,
             'responses': records, 'errors': errors}
    if not re.fullmatch(r'http://127\.0\.0\.1(?::[0-9]{1,5})?', origin) or page.url != entry or page.evaluate("navigator.onLine") is not False:
        errors.append('OFFLINE_ENTRY_NOT_CONFIRMED')
        return trace
    trace['offline'] = True

    def request_started(req):
        # Record all declared URLs (regardless of actual destination) and all
        # document/script/stylesheet requests in this page, not worker-origin requests.
        if req.url not in expected and req.resource_type not in RESOURCE_TYPES:
            return
        if len(tracked) >= 300:
            if 'TOO_MANY_REQUESTS' not in errors:
                errors.append('TOO_MANY_REQUESTS')
            return
        try:
            if req.frame != page.main_frame:
                errors.append('NON_MAIN_FRAME_REQUEST')
                return
        except Exception:
            errors.append('REQUEST_PROVENANCE_UNAVAILABLE')
            return
        # Omit actual undeclared URLs from the evidence (they can contain secrets).
        url = req.url if req.url in expected else 'UNDECLARED'
        record = dict(url=url, resourceType=req.resource_type, method=req.method,
                      redirected=req.redirected_from is not None, failed=True,
                      status=None, fromServiceWorker=None, sha256=None)
        records.append(record)
        tracked[req] = record

    def request_finished(req):
        rec = tracked.get(req)
        if rec is None:
            return
        rec['finished'] = True

    def request_failed(req):
        rec = tracked.get(req)
        if rec is not None:
            rec['failed'] = True
            rec['finished'] = False

    page.on('request', request_started)
    page.on('requestfinished', request_finished)
    page.on('requestfailed', request_failed)
    try:
        try:
            page.reload(wait_until='load', timeout=10000)
            trace['captureComplete'] = True
        except Exception:
            errors.append('RELOAD_DID_NOT_COMPLETE')
    finally:
        page.remove_listener('request', request_started)
        page.remove_listener('requestfinished', request_finished)
        page.remove_listener('requestfailed', request_failed)

    # Read the browser's recorded response bodies, without issuing another request.
    # A missing/evicted response body (including HTTP memory-cache reuse) must fail closed.
    for req, rec in tracked.items():
        if not rec.pop('finished', False):
            continue
        try:
            response = req.response()
            if response is None:
                continue
            if response.url != rec['url']:
                errors.append('UNDECLARED_OR_REDIRECTED_RESPONSE')
                continue
            rec['status'] = response.status
            rec['fromServiceWorker'] = response.from_service_worker
            length = response.header_value('content-length')
            if length and int(length) > LIMIT:
                errors.append('BODY_TOO_LARGE')
                continue
            body = response.body()
            if len(body) > LIMIT:
                errors.append('BODY_TOO_LARGE')
                continue
            rec['sha256'] = hashlib.sha256(body).hexdigest()
            rec['failed'] = False
        except Exception:
            errors.append('RESPONSE_BODY_OR_METADATA_UNAVAILABLE')
    if page.url != entry or page.evaluate("navigator.onLine") is not False:
        errors.append('OFFLINE_ENTRY_CHANGED')
        trace['captureComplete'] = False
    return trace
