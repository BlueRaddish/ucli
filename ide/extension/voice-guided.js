'use strict';

const {LIMIT}=require('./voice-core');
const {cleanup}=require('./voice-review');

const questions=[
  ['Outcome','What should the result look like?'],
  ['Constraints','What must stay unchanged or out of scope?'],
  ['Assumptions to verify','What should be confirmed before starting?']
];

async function guidedPrompt(ui,original,checkCurrent){
  const sections=[cleanup(original)||original.trim()];
  for(const [heading,prompt] of questions){
    checkCurrent();
    const answer=await ui.showInputBox({
      title:'Clarify locally · '+heading, prompt, placeHolder:'Enter to skip · Esc to discard all answers',
      validateInput:value=>value.trim().length>1000?'Keep this answer under 1,001 characters.':undefined
    });
    if(answer===undefined)return;
    checkCurrent();
    if(answer.trim())sections.push(heading+'\n'+answer.trim());
  }
  const proposal=sections.join('\n\n');
  if(proposal.length>LIMIT)throw new Error('The combined prompt is too long. Shorten the transcript or answers first.');
  return proposal;
}
module.exports={guidedPrompt};
