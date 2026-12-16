"""Send generated audio from a disposable, explicitly paired loopback client."""
import hashlib
import http.client
import json
from pathlib import Path
import re
import secrets
import subprocess
import time
import uuid


def exercise_take(proof, project, voice, page, native, action, enter, check):
    assert re.fullmatch(r'project-[0-9a-f]{24}',project)
    profile=proof/'profile'/'User'/'workspaceStorage'
    homes=list(profile.glob('*/blueraddish.ucli-ide'))
    assert len(homes)==1 and homes[0].resolve().is_relative_to(proof.resolve())
    storage=homes[0]/'devices-v1'/project
    assert not storage.exists()
    app=next((proof/'extensions').glob('blueraddish.ucli-ide-0.*'))
    worker=app/'devices-worker.js'
    assert worker.resolve().is_relative_to(proof.resolve())
    lease=str(uuid.uuid4())
    token=secrets.token_hex(32)
    sample=(proof/'qa.wav').read_bytes()
    assert sample.startswith(b'RIFF') and len(sample)<=9600044

    def read(file):
        end=time.monotonic()+10
        while time.monotonic()<end:
            if file.is_file():
                return json.loads(file.read_text(encoding='utf8'))
            if proc.poll() is not None:
                raise RuntimeError('The disposable device service stopped unexpectedly.')
            time.sleep(.06)
        raise TimeoutError('No reply from the disposable device service')

    def owner(command,**args):
        key=str(uuid.uuid4())
        temp=storage/(key+'.tmp')
        request=storage/(key+'.request')
        response=storage/(key+'.reply')
        temp.write_text(json.dumps(dict(token=key,id=project,lease=lease,command=dict(action=command,**args),
                                        deadline=int(time.time()*1000)+7500)),encoding='utf8')
        temp.replace(request)
        result=read(response)
        response.unlink()
        assert result['token']==key and result['lease']==lease and 'error' not in result
        return result['value']

    def paired(data,upload=None):
        conn=http.client.HTTPConnection('127.0.0.1',port,timeout=8)
        headers={'Content-Type':'audio/wav' if upload else 'application/json',
                 'Origin':'http://127.0.0.1:'+str(port),'Authorization':'Bearer '+token}
        if upload:
            headers['X-UCLI-Take']=upload
        try:
            conn.request('POST','/device',body=data if upload else json.dumps(data),headers=headers)
            reply=conn.getresponse()
            assert reply.status==200,reply.status
            return json.loads(reply.read())
        finally:
            conn.close()

    def confirm(button,*details):
        modal=native.locator('.monaco-dialog-box')
        modal.wait_for()
        assert all(part in modal.inner_text() for part in details),modal.inner_text()
        native.evaluate('Array.from(document.querySelectorAll(".monaco-dialog-box .monaco-button")).find(e=>e.innerText.trim()==='+json.dumps(button)+').click()')
        time.sleep(.45)

    script="""const [file,root,id,lease]=process.argv.slice(1);
const w=require(file);
w.configure(root,id,'QA project').then(()=>w.run(root,id,lease)).catch(()=>process.exitCode=1);"""
    proc=subprocess.Popen(['node','-e',script,worker,storage,project,lease],
                          cwd=proof,creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        beat=read(storage/'worker.json')
        assert beat['lease']==lease and beat['pid']==proc.pid and beat['id']==project
        port=beat['port']
        assert 24000<=port<47000
        pin=owner('invite')['pin']
        pending=paired(dict(action='pair',name='QA recorder',pin=pin))
        waiting=owner('status')['waiting']
        assert waiting['check']==pending['check']==hashlib.sha256(token.encode()).hexdigest()[:12]
        owner('approve',id=waiting['id'])
        assert not paired(dict(action='sync')).get('take')
        action('tool',name='devices')
        enter('Devices ·','Receive one WAV')
        enter('Receive one WAV','QA recorder')
        confirm('Allow for 2 minutes','QA recorder')
        offer=paired(dict(action='sync'))['take']
        check(offer['state']=='open','Desktop consent enables one short-lived WAV transfer for the selected device')
        voice.locator('#voice .editor textarea').fill('Prior local transcript.')
        before='Prior local transcript.'
        assert paired(sample,upload=offer['id'])['ok']
        ready=owner('status')['take']
        check(ready['state']=='ready' and ready['digest']==hashlib.sha256(sample).hexdigest() and
              voice.locator('#voice .editor textarea').input_value()==before,
              'The worker verifies the WAV while the existing transcript remains unchanged')
        action('tool',name='devices')
        enter('Devices ·','Receive one WAV')
        enter('Ready · QA recorder','Review in Voice')
        confirm('Transcribe locally','Transcribe this WAV','QA recorder')
        transcript=voice.locator('#voice .editor textarea')
        end=time.monotonic()+35
        while time.monotonic()<end and 'project' not in transcript.input_value().lower():time.sleep(.15)
        check('project' in transcript.input_value().lower() and transcript.input_value().startswith(before)
              and voice.evaluate('document.querySelector("#destination").value')=='review'
              and action('state')['draft']=='Unsent follow-up survives restart',
              'One paired WAV reaches Windows recognition and appends only to local transcript review')
        check(not owner('status').get('take') and not paired(dict(action='sync')).get('take'),
              'The transferred recording leaves no reusable permission on either side')
        page.screenshot(path=str(proof/'paired-transcript.png'))
        def share(headline,route,expected):
            action('tool',name='devices')
            enter('Devices ·','Share an update')
            enter('Share an update ·','Write a short update')
            enter('Update title',headline)
            enter('Update text','Disposable delivery check')
            enter('Choose how to notify',route)
            confirm('Share update',headline,route,'Disposable delivery check')
            saved=[row for row in owner('status')['entries'] if row['title']==headline]
            assert len(saved)==1 and saved[0]['delivery']==expected
            return saved[0]['id']
        paired(dict(action='sync'))
        selected=share('First eligible tab','Recent tab or desktop','paired')
        def claim(identity):
            return paired(dict(action='claimAlerts',ids=[identity]))['ids']
        owner('quiet',value='mute')
        check(claim(selected)==[],'Device mute holds a reviewed alert without consuming it')
        owner('quiet',value=None)
        check(claim(selected)==[selected] and claim(selected)==[],
              'One active paired tab receives the automatic route once after mute clears')
        paired(dict(action='read',target=selected))
        check(next(row for row in owner('status')['entries'] if row['id']==selected)['read'],
              'A paired read receipt reaches the editor worker')
        inbox=share('Silent inbox item','Shared inbox only','inbox')
        action('tool',name='devices')
        enter('Devices ·','Shared inbox')
        enter('Shared updates ·','Silent inbox item')
        confirm('Mark read on all devices','Disposable delivery check')
        check(not claim(inbox) and next(row for row in paired(dict(action='sync'))['entries'] if row['id']==inbox)['read'],
              'Editor read on a silent update reaches the paired tab without a second interruption')
        desktop=share('Desktop route QA','Desktop alert and shared inbox','desktop')
        check(not claim(desktop) and native.evaluate("Array.from(document.querySelectorAll('.notification-list-item-message')).some(el=>el.innerText.includes('Desktop route QA'))"),
              'The desktop route posts an editor notice and withholds the paired alert')
        spoken=share('Voice route QA','Paired tab alerts','paired')
        action('tool',name='devices')
        enter('Devices ·','Shared inbox')
        enter('Shared updates ·','Voice route QA')
        confirm('Review in Voice…','Disposable delivery check')
        confirm('Cancel','Read this result aloud once?', 'Voice route QA')
        check(claim(spoken)==[spoken] and claim(spoken)==[],
              'Cancelling Voice leaves the exact alert eligible for one paired delivery')
        owner('stop')
        proc.wait(timeout=10)
        assert proc.returncode==0
    finally:
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=10)
