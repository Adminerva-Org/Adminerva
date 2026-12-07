// Minimal dependency-free XLSX writer for plain, private tabular exports.
// All text is inline text, never a formula; no external URLs or data connections.
const utf8=new TextEncoder();
const xml=s=>String(s??"").replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu,"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const declaration='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const ns="http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packageRel="http://schemas.openxmlformats.org/package/2006/relationships";
function col(n){let s="";for(n++;n;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;}
function crc32(bytes){let crc=0xffffffff;for(const byte of bytes){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
function zipStore(files){
 const chunks=[],central=[];let offset=0,centralSize=0;
 for(const [name,contents] of Object.entries(files)){
  const filename=utf8.encode(name),data=utf8.encode(contents),crc=crc32(data);
  const header=new Uint8Array(30+filename.length),v=new DataView(header.buffer);
  v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(12,33,true);
  v.setUint32(14,crc,true);v.setUint32(18,data.length,true);v.setUint32(22,data.length,true);v.setUint16(26,filename.length,true);header.set(filename,30);
  const directory=new Uint8Array(46+filename.length),d=new DataView(directory.buffer);
  d.setUint32(0,0x02014b50,true);d.setUint16(4,20,true);d.setUint16(6,20,true);d.setUint16(14,33,true);
  d.setUint32(16,crc,true);d.setUint32(20,data.length,true);d.setUint32(24,data.length,true);d.setUint16(28,filename.length,true);d.setUint32(42,offset,true);directory.set(filename,46);
  chunks.push(header,data);central.push(directory);offset+=header.length+data.length;centralSize+=directory.length;
 }
 const end=new Uint8Array(22),v=new DataView(end.buffer);v.setUint32(0,0x06054b50,true);v.setUint16(8,central.length,true);v.setUint16(10,central.length,true);v.setUint32(12,centralSize,true);v.setUint32(16,offset,true);
 const out=new Uint8Array(offset+centralSize+22);let pos=0;for(const c of [...chunks,...central,end]){out.set(c,pos);pos+=c.length;}return out;
}
export function buildTabularXlsx(rows,{sheetName="Report",headerRow=1,freezeColumns=0,widths=[]}={}){
 if(!Array.isArray(rows)||!rows.length||rows.length>10000||rows.some(row=>!Array.isArray(row)||row.length>256))throw Error("Export exceeds the supported tabular size.");
 if(typeof sheetName!=="string"||!sheetName.length||sheetName.length>31||/[\\/\[\]:*?]/.test(sheetName))throw Error("Invalid worksheet name.");
 if(!Number.isInteger(headerRow)||headerRow<1||headerRow>rows.length||!Number.isInteger(freezeColumns)||freezeColumns<0||freezeColumns>256)throw Error("Invalid export layout.");
 const maxCols=Math.max(1,...rows.map(row=>row.length));
 const columns=Array.from({length:maxCols},(_,i)=>'<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+Math.min(80,Math.max(5,Number(widths[i])||14))+'" customWidth="1"/>').join("");
 const data=rows.map((row,i)=>'<row r="'+(i+1)+'">'+row.map((value,j)=>{
  const ref=col(j)+(i+1),style=i+1===headerRow?1:0;
  if(typeof value==="number"&&Number.isFinite(value))return '<c r="'+ref+'" s="'+style+'"><v>'+value+'</v></c>';
  return '<c r="'+ref+'" s="'+style+'" t="inlineStr"><is><t xml:space="preserve">'+xml(value)+'</t></is></c>';
 }).join("")+'</row>').join("");
 const pane='<pane xSplit="'+freezeColumns+'" ySplit="'+headerRow+'" topLeftCell="'+col(freezeColumns)+(headerRow+1)+'" activePane="'+(freezeColumns?"bottomRight":"bottomLeft")+'" state="frozen"/>';
 return zipStore({
  "[Content_Types].xml":declaration+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
  "_rels/.rels":declaration+'<Relationships xmlns="'+packageRel+'"><Relationship Id="rId1" Type="'+rel+'/officeDocument" Target="xl/workbook.xml"/></Relationships>',
  "xl/workbook.xml":declaration+'<workbook xmlns="'+ns+'" xmlns:r="'+rel+'"><sheets><sheet name="'+xml(sheetName)+'" sheetId="1" r:id="rId1"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels":declaration+'<Relationships xmlns="'+packageRel+'"><Relationship Id="rId1" Type="'+rel+'/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="'+rel+'/styles" Target="styles.xml"/></Relationships>',
  "xl/styles.xml":declaration+'<styleSheet xmlns="'+ns+'"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF334155"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
  "xl/worksheets/sheet1.xml":declaration+'<worksheet xmlns="'+ns+'"><dimension ref="A1:'+col(maxCols-1)+rows.length+'"/><sheetViews><sheetView workbookViewId="0">'+pane+'</sheetView></sheetViews><sheetFormatPr defaultRowHeight="16"/><cols>'+columns+'</cols><sheetData>'+data+'</sheetData><pageSetup orientation="landscape" paperSize="9"/></worksheet>'
 });
}
export function downloadTabularXlsx(rows,filename,options){
 const bytes=buildTabularXlsx(rows,options),blob=new Blob([bytes],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}),url=URL.createObjectURL(blob);
 const link=document.createElement("a");link.href=url;link.download=filename.endsWith(".xlsx")?filename:filename+".xlsx";link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
