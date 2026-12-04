const http=require('http');
const dir=process.argv[2];
if(!dir){console.log('usage: node reload2.cjs <dir>');process.exit(2);}
const req=http.request({host:'127.0.0.1',port:2007,path:'/dev/addons/reload?directory='+encodeURIComponent(dir),method:'POST',headers:{'x-pulsesync-addon-dev':'1'}},res=>{let b='';res.on('data',c=>b+=c);res.on('end',()=>{console.log(res.statusCode, b);});});
req.on('error',e=>console.log('ERR',e.message));
req.end();
