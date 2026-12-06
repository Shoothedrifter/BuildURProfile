import {expect,it} from 'vitest';
import {awardMetadata,compactAward} from './pixelAwards';
const item=(title:string,details=title)=>({itemId:'award',title,details,facts:[],supplement:{text:'',links:[],images:[]}});
it('uses explicit levels and unambiguous years without inferring a national award from the event name',()=>{
 expect(awardMetadata(item('全国大学生竞赛省赛')).levels).toEqual([]);
 expect(awardMetadata(item('2024年国家级竞赛')).levels).toEqual(['国家级']);
 expect(awardMetadata(item('2024年国家级竞赛')).year).toBe('2024');
 expect(awardMetadata(item('2023—2024年竞赛')).year).toBeUndefined();
 expect(awardMetadata(item('竞赛','未获得国家级奖项')).levels).toEqual([]);
});
it('compresses only redundant title text while preserving the original data',()=>{
 const original=item('国家级创新赛','国家级创新赛，一等奖');
 expect(compactAward(original).details).toBe('一等奖');expect(original.details).toBe('国家级创新赛，一等奖');
 expect(compactAward(item('奖项 A','奖项 A。')).details).toBe('');
 expect(compactAward(item('奖项 A','独立的获奖说明')).details).toBe('独立的获奖说明');
});
it('does not fabricate award dates from prize amounts or arbitrary four-digit numbers',()=>{
 expect(awardMetadata(item('竞赛','一等奖，奖金2024元')).year).toBeUndefined();
 expect(awardMetadata({...item('竞赛'),facts:[{key:'year',label:'获奖年份',value:'2024'}]}).year).toBe('2024');
 expect(awardMetadata(item('竞赛','获奖日期 2024-05-01')).year).toBe('2024');
});
