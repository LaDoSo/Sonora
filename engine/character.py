"""Compact, local acoustic measurements shared by browsing and arrangement hints.

The values describe the loudest decoded channel. They do not predict a genre,
chord progression, timbre name, or a calibrated loudness in LUFS.
"""
from __future__ import annotations
from functools import lru_cache
import math, re, struct, zlib
from typing import NamedTuple
import numpy as np


class Shape(NamedTuple):
    peak: float          # dBFS
    crest: float         # peak / rms, dB
    lead: int            # ms before the first significant attack
    attack: int          # ms from start to the highest short-term rms
    end: int             # ms from start to last significant energy
    hits: int            # separated onsets, conservative
    low: float           # share of energy below 165 Hz
    high: float          # share of energy above 3500 Hz
    narrow: float        # concentration near one frequency, after the attack
    identity: int        # fast duplicate hint, combined with waveform and length


_SCHEMA = struct.Struct('<ffIIIIfffI')


def shape(blob):
    return Shape(*_SCHEMA.unpack(blob)) if blob and len(blob)==_SCHEMA.size else None


@lru_cache(maxsize=32)
def _window(n):
    return np.hanning(n).astype(np.float32)


def describe(mono, rate, duration):
    """Use a bounded prefix, the same one the main waveform reader decoded."""
    if rate < 4000 or rate > 384000 or not len(mono):
        return None
    y = np.asarray(mono[:min(int(rate*16),1280000)],dtype=np.float32)
    if not np.isfinite(y).all():
        y=np.nan_to_num(y,nan=0.,posinf=0.,neginf=0.)
    peak = float(np.abs(y).max())
    if peak < 1e-6 or (len(y)<rate*.05 and float(y.max())-float(y.min())<1e-6):
        return _SCHEMA.pack(-120,0,0,0,0,0,0,0,0,0)
    # Hash a few small regions, never a full long recording. This is a
    # duplicate hint only. Nothing on disk is merged or discarded.
    crc = zlib.crc32(y[:4096].tobytes())
    crc = zlib.crc32(y[len(y)//2:len(y)//2+2048].tobytes(),crc)
    crc = zlib.crc32(y[-2048:].tobytes(),crc)
    x = y / peak
    step = max(1,round(.004*rate))
    energy = np.add.reduceat(x*x,np.arange(0,len(x),step))/step
    rms = np.sqrt(energy)
    crest = -10*math.log10(max(1e-12,float(energy.sum())*step/len(x)))
    top = float(rms.max())
    peak_at = int(rms.argmax())
    active = np.flatnonzero(rms >= top*.045)
    start = int(active[0]);end = int(active[-1])+1
    # A secondary strike must rise out of a lull and carry real energy.
    smooth = np.convolve(np.pad(rms,1),[.25,.5,.25],mode='valid')
    hi = smooth.max()
    before = np.minimum.reduce([np.pad(smooth,(i,0))[:len(smooth)] for i in (2,4,6)])
    strikes = np.flatnonzero((smooth>.25*hi)&(smooth>before*2.3)&(smooth-before>hi*.18))
    hits = 0; last = -1000
    for i in strikes:
        if i-last >= 15:
            hits+=1
        last = int(i)
    # Restrict work on long files. Leave transients and upper octaves intact.
    n=max(32,round(.05*rate))
    if len(x)<n:
        x=np.pad(x,(0,n-len(x)))
    count = min(32,1+math.ceil((len(x)-n)/(.5*n)))
    ix=np.linspace(0,len(x)-n,count,dtype=np.int64)
    frames = np.stack([x[i:i+n] for i in ix]);frames -= frames.mean(axis=1,keepdims=True)
    nfft = 1 << (n-1).bit_length()
    spec = np.abs(np.fft.rfft(frames*_window(n),nfft,axis=1))**2
    total = float(spec.sum())
    if total < 1e-12:
        return _SCHEMA.pack(-120,0,0,0,0,0,0,0,0,crc)
    low = float(spec[:,:round(165*nfft/rate)].sum())/total
    high = float(spec[:,round(3500*nfft/rate):].sum())/total
    # Estimate narrow-band tails without mistaking the initial transient for
    # a stable note. The peak may differ between frames.
    after = (ix>=max(0,start*step+rate*.04)) & (spec.sum(axis=1)>total*.001)
    tail = spec[after] if after.any() else spec
    rad=max(1,round(nfft/rate*31));k=tail.argmax(axis=1)
    bins=k[:,None]+np.arange(-rad,rad+1)
    bins=np.where((bins>=0)&(bins<tail.shape[1]),bins,-1)
    main = np.where(bins>=0,tail[np.arange(len(k))[:,None],bins],0.)
    narrow = float(main.sum())/max(1e-12,float(tail.sum()))
    ms=step*1000/rate
    return _SCHEMA.pack(20*math.log10(peak),crest,round(start*ms),round(peak_at*ms),
                        round(end*ms),hits,low,high,narrow,crc)
