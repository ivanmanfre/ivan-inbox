"""Validate a reviewed release. --apply merges stable study IDs and checks the stored rows."""
import argparse
import datetime
import json
import os
import re
import urllib.request
from pathlib import Path
from urllib.parse import urlparse


def validate(studies):
    seen = set()
    for item in studies:
        key = item['id']
        source = urlparse(item['url'])
        if key in seen or not re.fullmatch('[a-z0-9-]+', key):
            raise ValueError(f'Duplicate or invalid id: {key}')
        seen.add(key)
        if source.scheme != 'https' or not source.hostname or source.username:
            raise ValueError(f'Invalid source: {key}')
        datetime.date.fromisoformat(item['checked'])
        fields = [item[k] for k in ('title','topic','publisher','caveat','sample','period')]
        columns = item['headings']
        if len(columns) < 2 or not item['rows']:
            raise ValueError(f'Missing data: {key}')
        for row in [columns, *item['rows']]:
            if len(row) != len(columns) or not all(isinstance(s, str) and s.strip() for s in fields + row):
                raise ValueError(f'Invalid row in {key}: {row}')
    if not seen:
        raise ValueError('Empty release')


def publish(studies):
    base = os.environ['SUPABASE_URL'].rstrip('/')
    key = os.environ['SUPABASE_SERVICE_KEY']
    if base != 'https://bjbvqvzbzczjbatgmccb.supabase.co':
        raise ValueError('Expected the Ivan Intel project')
    req = urllib.request.Request(base + '/rest/v1/intel_benchmarks?on_conflict=id',
        data=json.dumps(studies).encode(), headers={
            'apikey':key,'Authorization':'Bearer '+key,'Content-Type':'application/json',
            'Prefer':'resolution=merge-duplicates,return=representation'})
    with urllib.request.urlopen(req,timeout=40) as res:
        stored=json.load(res)
    if {r['id']:r for r in stored} != {r['id']:r for r in studies}:
        raise ValueError('Stored data differs from input')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('release',type=Path)
    parser.add_argument('--apply',action='store_true')
    args=parser.parse_args()
    studies=json.loads(args.release.read_text())
    validate(studies)
    if args.apply:
        publish(studies)
    print('Stored' if args.apply else 'Validated',len(studies),'tables,',
          sum(len(x['rows']) for x in studies),'rows,',len({x['url'] for x in studies}),'sources')
