import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fake = fileURLToPath(new URL('./fake-ai.cjs', import.meta.url));

export function fakeClaude(root, { write = true, failOn, capture, failed, unfinished } = {}) {
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, 'claude'),
    [
      '#!/usr/bin/env node',
      'const fs=require("node:fs");',
      'const {kind,receiptFor}=require(' + JSON.stringify(fake) + ');',
      'const args=process.argv.slice(2);',
      'if(args[0]==="--version")process.exit(0);',
      'const prompt=args.at(-1);',
      ...(capture ? ['fs.appendFileSync(' + JSON.stringify(path.join(root, 'prompts.log')) + ',prompt+"\\n");'] : []),
      'fs.appendFileSync(' +
        JSON.stringify(path.join(root, 'calls.log')) +
        ',kind(prompt)+"\\n");',
      ...(failOn
        ? [
            'if(kind(prompt)===' +
              JSON.stringify(failOn) +
              '&&!fs.existsSync(' +
              JSON.stringify(path.join(root, 'recovered')) +
              ')){console.log(JSON.stringify({type:"result",is_error:true,result:"模拟中断"}));process.exit(1);}',
          ]
        : []),
      'const marker="完成后把回执写入：";',
      'const direct=!prompt.includes(marker);',
      'let result="ok";',
      ...(write
        ? [
            'const data=receiptFor(prompt,process.cwd());',
            ...(failed ? ['if(kind(prompt)==="land")Object.assign(data.rules[0],{status:"failed",error:"模拟失败"});'] : []),
            ...(unfinished ? ['if(kind(prompt)==="land")data.unfinished=["尚未完成的检查"];'] : []),
            'const receipt=JSON.stringify(data);',
            'if(direct)result=receipt;',
            'else fs.writeFileSync(prompt.slice(prompt.lastIndexOf(marker)+marker.length).trim(),receipt);',
          ]
        : []),
      'console.log(JSON.stringify({type:"result",is_error:false,result}));',
    ].join('\n'),
    { mode: 0o755 },
  );
  return bin;
}
