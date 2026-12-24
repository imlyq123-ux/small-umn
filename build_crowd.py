#!/usr/bin/env python3
"""Where people walk, stand, sit and wait, and at what height every line of traffic runs -> crowd.json.gz

The page itself works this out (crowd.js, actors.js), which takes it several seconds; here it is asked to do so in a
browser and the answer is kept. Run again after the terrain, streets, buildings, props or trees have changed.
Usage: build_crowd.py [address of the running site]      needs playwright with chromium
"""
import gzip, json, os, sys
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
site = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8000'
with sync_playwright() as p:
    browser = p.chromium.launch(args=['--use-gl=angle', '--use-angle=gl-egl', '--ignore-gpu-blocklist'])
    page = browser.new_page(viewport={'width': 640, 'height': 400})
    page.goto(f'{site}/?plan&debug&nointro&quality=low', wait_until='commit')
    page.wait_for_function('window.umn && umn.actors', timeout=300000)
    plan = page.evaluate('umn.actors.ready.then(() => umn.actors.plan())')
    browser.close()
text = json.dumps(plan, separators=(',', ':')).encode()
with open(os.path.join(HERE, 'crowd.json.gz'), 'wb') as f:
    f.write(gzip.compress(text, 9, mtime=0))
print(len(plan['routes']), 'paths', len(plan['people']), 'people', len(plan['lines']), 'lines', os.path.getsize(os.path.join(HERE, 'crowd.json.gz')), 'bytes')
