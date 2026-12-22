// 每个进程只保留计数和最近 200 次耗时，不留请求路径、账号、消息或凭据。
export function createRuntimeHealth() {
  const startedAt = new Date().toISOString();
  const samples = [];
  let requests = 0, serverErrors = 0;
  const notifications = { sent:0, failed:0, dispatchErrors:0, lastErrorAt:null };
  return {
    observe(_req,res,next) {
      const start = performance.now();
      res.once('finish',()=>{
        samples[requests++ % 200] = Math.ceil(performance.now()-start);
        if(res.statusCode >= 500) serverErrors++;
      });
      next();
    },
    record(result) {
      notifications[result]++;
      if(result!=='sent') notifications.lastErrorAt=new Date().toISOString();
    },
    snapshot() {
      const times = samples.slice().sort((a,b)=>a-b);
      return {
        startedAt, requests, serverErrors, sampleCount:times.length,
        p95Ms:times[Math.ceil(times.length*0.95)-1] ?? null,
        memoryMiB:Math.round(process.memoryUsage().rss/1048576),
        notifications:{...notifications}
      };
    }
  };
}
