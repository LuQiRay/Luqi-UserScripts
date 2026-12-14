#!/usr/bin/env python3
"""Create and verify a CRX3 RSA-SHA256 package from the validated ZIP."""
import argparse
import hashlib
import os
import struct
import subprocess
import tempfile
from pathlib import Path
import zipfile
import json

def varint(n):
    out=bytearray()
    while n>127:
        out.append((n&127)|128);n>>=7
    out.append(n)
    return bytes(out)

def field(n,data):
    return varint(n*8+2)+varint(len(data))+data

def run(*args, input=None):
    return subprocess.run(args,input=input,stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=True).stdout

def sign(zip_path):
    key=os.environ.get('CRX_PRIVATE_KEY','')
    if not key.strip():
        raise SystemExit('Missing CRX_PRIVATE_KEY GitHub Actions secret')
    archive=zip_path.read_bytes()
    with zipfile.ZipFile(zip_path) as z:
        if z.testzip() is not None:raise ValueError('Invalid ZIP')
        manifest=json.loads(z.read('manifest.json'))
        if manifest.get('manifest_version')!=3:raise ValueError('Expected MV3')
    with tempfile.TemporaryDirectory() as tmp:
        k=Path(tmp)/'key.pem'
        fd=os.open(k,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(fd,'w') as f:f.write(key.strip()+'\n')
        run('openssl','rsa','-in',str(k),'-check','-noout')
        pub=run('openssl','pkey','-in',str(k),'-pubout','-outform','DER')
        identity=hashlib.sha256(pub).digest()[:16]
        ext_id=''.join(chr(97+int(x,16)) for x in identity.hex())
        expected='lofgkaphliphieeaaflijjdemhholpgb'
        if ext_id!=expected:raise ValueError('Signing key does not match expected extension ID: '+ext_id)
        signed=field(1,identity)
        data=b'CRX3 SignedData\x00'+struct.pack('<I',len(signed))+signed+archive
        sig=run('openssl','dgst','-sha256','-sign',str(k),input=data)
        public_pem=Path(tmp)/'public.pem';public_pem.write_bytes(run('openssl','pkey','-in',str(k),'-pubout'))
        signature=Path(tmp)/'signature';signature.write_bytes(sig)
        run('openssl','dgst','-sha256','-verify',str(public_pem),'-signature',str(signature),input=data)
    proof=field(1,pub)+field(2,sig)
    header=field(2,proof)+field(10000,signed)
    crx=b'Cr24'+struct.pack('<II',3,len(header))+header+archive
    target=zip_path.with_suffix('.crx');target.write_bytes(crx)
    (target.parent/(target.name+'.sha256')).write_text(hashlib.sha256(crx).hexdigest()+'  '+target.name+'\n',encoding='ascii')
    assert target.read_bytes()[12+len(header):]==archive
    print('Verified CRX3:',target.name,'Extension ID:',ext_id)
    return target

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('zip',type=Path);args=p.parse_args();sign(args.zip)
