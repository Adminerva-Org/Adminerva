/** Validates a school-owned layout projection. This is not authorization or issuance. */
const sizes=Object.freeze({a4:[210,297],letter:[215.9,279.4],legal:[215.9,355.6]});
const validId=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
const mm=(value,min,max)=>typeof value==='number'&&Number.isFinite(value)&&value>=min&&value<=max&&Math.abs(Math.round(value*10)-value*10)<1e-8;
export function normalizeSchoolDocumentLayout(input,{schoolId,templateId,revision}={}){
 if(!input||!validId(schoolId)||!validId(templateId)||!Number.isSafeInteger(revision)||revision<1||input.schoolId!==schoolId||input.templateId!==templateId||input.revision!==revision)throw Error('Document layout scope or revision mismatch.');
 const {paperSize,orientation,margins}=input;
 if(!['portrait','landscape'].includes(orientation)||!margins||!['top','right','bottom','left'].every(k=>mm(margins[k],5,40)))throw Error('Invalid document orientation or margins.');
 let dimensions;
 if(Object.hasOwn(sizes,paperSize))dimensions=[...sizes[paperSize]];
 else if(paperSize==='custom'&&mm(input.widthMm,80,600)&&mm(input.heightMm,80,600))dimensions=[input.widthMm,input.heightMm].sort((a,b)=>a-b);
 else throw Error('Unsupported document paper size.');
 const [widthMm,heightMm]=orientation==='landscape'?[dimensions[1],dimensions[0]]:dimensions;
 if(widthMm-margins.left-margins.right<50||heightMm-margins.top-margins.bottom<50)throw Error('Document margins leave insufficient printable area.');
 return Object.freeze({schoolId,templateId,revision,paperSize,orientation,widthMm,heightMm,margins:Object.freeze({top:margins.top,right:margins.right,bottom:margins.bottom,left:margins.left})});
}
/** Generate only numeric page CSS; never accept arbitrary institution CSS/HTML. */
export function schoolDocumentPageRule(input,scope){
 const l=normalizeSchoolDocumentLayout(input,scope),m=l.margins;
 return `@page { size: ${l.widthMm}mm ${l.heightMm}mm; margin: ${m.top}mm ${m.right}mm ${m.bottom}mm ${m.left}mm; }`;
}
