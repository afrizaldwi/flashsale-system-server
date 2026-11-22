SELECT json_build_object(
  'waiting',count(*) FILTER(WHERE state='WAITING'),'pending',count(*) FILTER(WHERE state='PENDING'),
  'enqueued',count(enqueued),'confirmed',count(*) FILTER(WHERE state='CONFIRMED'),
  'rejected',count(*) FILTER(WHERE state='REJECTED'),'expired',count(*) FILTER(WHERE state='EXPIRED'),
  'dead',count(*) FILTER(WHERE state='DEAD'),'retries',coalesce(sum(greatest(0,attempts-1)),0),
  'queueSeconds',percentile_cont(ARRAY[0.5,0.95,0.99,1]) WITHIN GROUP(ORDER BY extract(epoch FROM started-enqueued)),
  'roomSeconds',percentile_cont(ARRAY[0.5,0.95,0.99,1]) WITHIN GROUP(ORDER BY extract(epoch FROM enqueued-joined)),
  'processingSeconds',percentile_cont(ARRAY[0.5,0.95,0.99,1]) WITHIN GROUP(ORDER BY extract(epoch FROM finished-started)),
  'commitsFirst15s',count(*) FILTER(WHERE state='CONFIRMED' AND finished<first_join + interval '15 seconds'),
  'enqueuedFirst15s',count(*) FILTER(WHERE enqueued<first_join + interval '15 seconds'),
  'commitSpanSeconds',extract(epoch FROM max(finished)-min(joined)))
FROM scale_command CROSS JOIN (SELECT min(joined) AS first_join FROM scale_command) epoch;

