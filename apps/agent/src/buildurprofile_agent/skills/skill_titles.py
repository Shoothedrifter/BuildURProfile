"""Deterministic capability titles from a validated immutable layout/plan."""

import re
from buildurprofile_agent.layout_unicode import decoration_only


_LEAD=r"[\s•●·*\-]*(?:\d+[.、)]\s*)?"
_BRACKET=re.compile(r"^"+_LEAD+r"【(?P<label>[^】\n]{1,100})】")
_COLON=re.compile(r"^"+_LEAD+r"(?P<label>[^：:\n，,;；。!！?？]{1,100})[：:]")


def _source_rows(spans,refs):
    """Cluster owned source runs by visual baseline, then read left to right."""
    by_span={}
    for ref in refs:by_span.setdefault(ref['spanId'],[]).append(ref)
    runs=[]
    for span_id,parts in by_span.items():
        span=spans[span_id];merged=[]
        for ref in sorted(parts,key=lambda r:r['start']):
            if merged and decoration_only(span['text'][merged[-1][1]:ref['start']]):merged[-1][1]=ref['end']
            else:merged.append([ref['start'],ref['end']])
        for start,end in merged:
            text=span['text'][start:end]
            if not decoration_only(text):runs.append(dict(span=span,start=start,text=text))
    center=lambda run:(run['span']['bbox'][1]+run['span']['bbox'][3])/2
    rows=[]
    for run in sorted(runs,key=lambda r:(r['span']['page'],center(r),r['span']['bbox'][0],r['start'])):
        span=run['span'];em=span['fontSize'] or max(1,span['bbox'][3]-span['bbox'][1]);middle=center(run)
        matches=[row for row in rows if row['page']==span['page'] and (
            abs(row['center']-middle)<=.5*min(row['em'],em)
            or abs(row['bottom']-span['bbox'][3])<=.4*min(row['em'],em))]
        row=min(matches,key=lambda r:abs(r['center']-middle)) if matches else None
        if row is None:
            row=dict(page=span['page'],center=middle,bottom=span['bbox'][3],em=em,runs=[]);rows.append(row)
        row['runs'].append(run);count=len(row['runs'])
        row['center']+=(middle-row['center'])/count
        row['bottom']+=(span['bbox'][3]-row['bottom'])/count
        row['em']=min(row['em'],em)
    for row in rows:
        row['runs'].sort(key=lambda r:(r['span']['bbox'][0],r['start']))
        row['text']=''.join(r['text'] for r in row['runs'])
        row['points']=[(r['span']['spanId'],i) for r in row['runs'] for i in range(r['start'],r['start']+len(r['text']))]
    return sorted(rows,key=lambda row:(row['page'],row['center'],row['runs'][0]['span']['bbox'][0]))


def skill_source_titles(layout,plan):
    """Use source labels, never generated summaries or neighbouring entries."""
    spans={s['spanId']:s for s in layout['spans']}
    result={}
    for anchor in plan['anchors']:
        if anchor['kind']!='skills':continue
        refs=anchor['sourceRefs']
        owned={(r['spanId'],i) for r in refs for i in range(r['start'],r['end'])}
        rows=_source_rows(spans,refs)
        if not rows:continue
        first=rows[0];raw=first['text']
        line=next((line.strip() for line in raw.splitlines() if line.strip()),'')
        fallback=line[:60].strip()
        label=None
        match=_BRACKET.match(raw) or _COLON.match(raw)
        if match:
            captured=match.group('label');candidate=captured.strip()
            label_start=match.start('label')+len(captured)-len(captured.lstrip())
            if candidate and all(first['points'][i] in owned or decoration_only(raw[i]) for i in range(label_start,label_start+len(candidate))):
                label=candidate
        if label is None:
            # A standalone styled heading needs a distinct following source
            # run. A bold tool list by itself is not evidence of a category.
            candidate=raw.strip()
            body=[r['span'] for row in rows[1:] for r in row['runs']]
            heading=[r['span'] for r in first['runs']]
            if (body and 0<len(candidate)<=100 and '\n' not in candidate
                    and not re.search(r'[：:，,;；。!！?？]',candidate)
                    and (all(s['bold'] for s in heading) or max(s['fontSize'] for s in body)>0
                         and min(s['fontSize'] for s in heading)>=1.2*max(s['fontSize'] for s in body))):
                begin=raw.index(candidate)
                if all(first['points'][i] in owned or decoration_only(raw[i]) for i in range(begin,begin+len(candidate))):label=candidate
        result[anchor['anchorId']]=dict(label=label,fallback=fallback)
    return result
