"""Source-backed capability grouping, used only by structure Skill v2."""

from __future__ import annotations

from dataclasses import dataclass
import math
import re

from buildurprofile_agent.layout_unicode import decoration_only
from buildurprofile_agent.providers.text_model import FormattedOutputError


class SkillGroupingInputLimit(ValueError):
    """Repeated cue evidence already exceeds the existing prompt budget."""


def _input_invalid():
    raise ValueError("INVALID_STRUCTURE_INPUT")


def _require(value):
    if not value:
        _input_invalid()


def _reject():
    error=FormattedOutputError("INVALID_STRUCTURE_PROPOSAL")
    error.reason="SKILL_GROUPING"
    raise error


def _integer(value):
    return type(value) is int or type(value) is float and math.isfinite(value) and value.is_integer()


def _points(refs):
    _require(isinstance(refs,list) and 1<=len(refs)<=500)
    result=[]
    for ref in refs:
        _require(isinstance(ref,dict) and set(ref)=={"spanId","start","end"})
        span,start,end=ref["spanId"],ref["start"],ref["end"]
        _require(isinstance(span,str) and 1<=len(span)<=140 and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]*",span)
                 and _integer(start) and _integer(end) and 0<=start<end<=12000)
        start,end=int(start),int(end)
        _require(len(result)+end-start<=200000)
        result.extend((span,index) for index in range(start,end))
    _require(len(result)==len(set(result)))
    return result


@dataclass
class SkillGrouping:
    units: dict
    points: dict
    characters: dict
    groups: list
    prompt: list


def prepare_skill_groups(data):
    """Validate cue provenance and strip source addresses from model context."""
    groups=data.get("skillGroups")
    _require(data.get("version")=="resume-structure-input-v2" and isinstance(groups,list) and len(groups)<=500)
    units={u["unitId"]:u for u in data["units"]}
    points,characters={},{}
    for unit_id,unit in units.items():
        source=_points(unit.get("sourceRefs"))
        _require(not any(point in characters for point in source))
        # Masked contact text has a different displayed length. It may be
        # selected whole, but base proposal validation forbids its fragments.
        chars=list(unit["text"]) if len(unit["text"])==len(source) else [None]*len(source)
        points[unit_id]=source
        characters.update(zip(source,chars))
        _require(len(characters)<=200000)
    public=set().union(*(set(points[i]) for i,u in units.items() if not u["private"]))
    seen=set();prepared=[];prompt=[];ref_count=0;evidence_size=0;candidate_count=0;bodies=set()
    for group in groups:
        _require(isinstance(group,dict) and set(group)=={"groupId","label","sourceRefs","contentRefs","unitIds","required"})
        key,label=group["groupId"],group["label"]
        _require(isinstance(key,str) and 1<=len(key)<=140 and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]*",key)
                 and key not in seen and isinstance(label,str) and 1<=len(label)<=100 and type(group["required"]) is bool)
        seen.add(key)
        ids=group["unitIds"]
        _require(isinstance(ids,list) and 1<=len(ids)<=5000 and all(isinstance(i,str) and i in units and not units[i]["private"] and not units[i]["identityKeys"] for i in ids)
                 and len(ids)==len(set(ids)))
        candidate_count+=len(ids)
        _require(candidate_count<=10000)
        for refs in (group["sourceRefs"],group["contentRefs"]):
            _require(isinstance(refs,list) and 1<=len(refs)<=500)
            ref_count+=len(refs)
            for ref in refs:
                _require(isinstance(ref,dict) and _integer(ref.get("start")) and _integer(ref.get("end")))
                evidence_size+=max(0,int(ref["end"])-int(ref["start"]))
        _require(ref_count<=5000)
        if evidence_size>120000:
            raise SkillGroupingInputLimit("INPUT_LIMIT")
        labels=set(_points(group["sourceRefs"]));content=set(_points(group["contentRefs"]))
        candidates=set().union(*(set(points[i]) for i in ids))
        _require(labels<=public and content<=candidates and not content&bodies)
        bodies.update(content)
        meaningful=lambda values:{p for p in values if characters[p] is None or not decoration_only(characters[p])}
        prepared.append(dict(required=group["required"],labels=meaningful(labels),content=meaningful(content),contentAll=content))
        members=[]
        member_ids=list(dict.fromkeys(ids+[i for i,u in units.items() if not u["private"] and labels&set(points[i])]))
        for unit_id in member_ids:
            unit=units[unit_id];source=points[unit_id];selected=labels|content
            indices=[i for i,p in enumerate(source) if p in selected]
            if len(unit["text"])!=len(source):
                _require(len(indices)==len(source))
                quotes=[unit["text"]]
            else:
                ranges=[]
                for index in indices:
                    if ranges and all(decoration_only(c) for c in unit["text"][ranges[-1][1]:index]):ranges[-1][1]=index+1
                    else:ranges.append([index,index+1])
                quotes=[unit["text"][a:b] for a,b in ranges]
            members.append(dict(unitId=unit_id,quotes=quotes))
        prompt.append(dict(groupId=key,label=label,required=group["required"],units=members))
    return SkillGrouping(units,points,characters,prepared,prompt)


def validate_skill_groups(answer,prepared):
    """Run after ordinary proposal/source validation; never weaken that guard."""
    claims=[]
    for entry in answer["entries"]:
        claimed=set()
        for unit_id in entry["unitIds"]:claimed.update(prepared.points[unit_id])
        for fragment in entry.get("fragments",[]):
            unit_id,quote=fragment["unitId"],fragment["quote"]
            start=prepared.units[unit_id]["text"].find(quote)
            if start<0:_reject()
            claimed.update(prepared.points[unit_id][start:start+len(quote)])
        claims.append((entry["kind"],claimed))
    skill_owners={}
    for group_index,group in enumerate(prepared.groups):
        if not group["required"]:continue
        owners={i for i,(kind,claimed) in enumerate(claims) if kind!="basicInfo" and claimed&group["contentAll"]}
        covered=set().union(*(claims[i][1] for i in owners)) if owners else set()
        if not group["content"]<=covered:_reject()
        skills={i for i in owners if claims[i][0]=="skills"}
        if len(skills)>1:_reject()
        if skills:
            owner=next(iter(skills))
            if owner in skill_owners and skill_owners[owner]!=group_index:_reject()
            skill_owners[owner]=group_index
            if not group["labels"]<=claims[owner][1]:_reject()
        elif not group["labels"]<=covered:_reject()
