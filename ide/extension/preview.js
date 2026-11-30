'use strict';
const vscode=require('vscode');
const path=require('node:path');
const fs=require('node:fs/promises');
const crypto=require('node:crypto');

function createPreview(context,{project,appendDraft}){
  return async function preview(){
    const p=project(),ui=vscode.window;
    const ensure=()=>{if(!p||project()?.id!==p.id||!vscode.workspace.isTrusted)throw new Error('Choose the original trusted project.');};
    ensure();
    const [uri]=await ui.showOpenDialog({title:'Inspect a local HTML page or saved snapshot',canSelectMany:false,
      defaultUri:vscode.Uri.file(p.path),filters:{HTML:['html','htm']}})||[];
    if(!uri)return;
    ensure();
    if(uri.scheme!=='file'||!/\.(html|htm)$/i.test(uri.fsPath))throw new Error('Choose an HTML file in the project.');
    const rel=path.relative(await fs.realpath(p.path),await fs.realpath(uri.fsPath));
    const st=await fs.lstat(uri.fsPath);
    if(!st.isFile()||st.size>1024*1024||path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep))throw new Error('Choose a project HTML file under 1 MiB.');
    const source=await fs.readFile(uri.fsPath,'utf8');
    ensure();
    const root=vscode.Uri.joinPath(context.extensionUri,'media');
    const panel=ui.createWebviewPanel('ucli.preview','Pick · '+path.basename(rel),vscode.ViewColumn.Beside,{enableScripts:true,localResourceRoots:[root]});
    const nonce=crypto.randomBytes(20).toString('hex');
    const file=name=>panel.webview.asWebviewUri(vscode.Uri.joinPath(root,name));
    panel.webview.html='<!doctype html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src '+panel.webview.cspSource+'; script-src \'nonce-'+nonce+'\'; base-uri \'none\'; form-action \'none\'"><link rel="stylesheet" href="'+file('preview.css')+'"></head><body><header><strong>Pick an element</strong><p id="origin"></p><p>Static structure only. Scripts, styles, media, form values and network requests are disabled.</p><textarea aria-label="Review selected context" rows="5" maxlength="12000" placeholder="Click an item below to review its text."></textarea><button disabled>Append to Agent draft</button><span role="status"></span></header><main></main><script nonce="'+nonce+'" src="'+file('preview.js')+'"></script></body></html>';
    let busy=false;
    panel.webview.onDidReceiveMessage(async msg=>{
      if(msg?.type==='ready')return panel.webview.postMessage({source,rel});
      if(msg?.type!=='attach'||typeof msg.text!=='string'||!msg.text.trim()||msg.text.length>12000||busy)return;
      busy=true;
      try{
        ensure();
        await appendDraft('HTML snapshot · '+rel+'\n'+msg.text,p.id);
        void panel.webview.postMessage({status:'Added to draft'});
      }catch(error){void ui.showWarningMessage(error.message);}
      finally{busy=false;}
    });
  };
}
module.exports={createPreview};
