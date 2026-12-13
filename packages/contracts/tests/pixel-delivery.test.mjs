import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {cleanConfig,assertDeliverableConfig} from '../src/validation.mjs';

const base=()=>{
 const config=JSON.parse(readFileSync('packages/contracts/fixtures/agent-golden.v3.json')).expected.config;
 config.templateId='pixel-world-v1';
 return {...config,heroArtwork:{styleId:'pixel-halfbody-v1',assetUrl:'data:image/png;base64,aGVsbG8=',alt:'个人像素头像'}};
};
test('only trusted delivery can persist a validated personal pixel portrait',()=>{
 const config=base();
 assert.throws(()=>cleanConfig(config),{status:400});
 const saved=JSON.parse(cleanConfig(config,{pixelAvatarDelivery:true}));
 assert.deepEqual(saved.heroArtwork,config.heroArtwork);
 assert.doesNotThrow(()=>assertDeliverableConfig(saved,{pixelAvatarDelivery:true}));
});
test('trusted pixel delivery still rejects private URLs, wrong styles, templates and cutouts',()=>{
 for(const patch of [{assetUrl:'/api/hero-assets/private'},{styleId:'forged'},
  {assetUrl:'https://example.test/avatar.png'},{cutoutAssetUrl:'data:image/png;base64,aGVsbG8='}]){
  const config=base();Object.assign(config.heroArtwork,patch);
  assert.throws(()=>cleanConfig(config,{pixelAvatarDelivery:true}),{status:400});
 }
 const config=base();config.templateId='cyber-creator-v1';
 assert.throws(()=>cleanConfig(config,{pixelAvatarDelivery:true}),{status:400});
});
