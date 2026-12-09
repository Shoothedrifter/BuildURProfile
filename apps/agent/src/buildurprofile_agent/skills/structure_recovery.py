"""Execution-local recovery for source-valid structure-v2 grouping candidates.

Only trusted Skill v2 code records a candidate, after the base source contract
has passed. The registry owns creation/reset; no candidate enters checkpoints.
"""

from contextvars import ContextVar
import copy


_slot=ContextVar('structure_v2_repair_candidate',default=None)


def begin_structure_recovery():
    value={}
    return value,_slot.set(value)


def end_structure_recovery(token):
    _slot.reset(token)


def retain_grouping_candidate(proposal):
    slot=_slot.get()
    if slot is not None:
        slot['result']=dict(proposal=copy.deepcopy(proposal),fallbackReason='INVALID_PROPOSAL')
