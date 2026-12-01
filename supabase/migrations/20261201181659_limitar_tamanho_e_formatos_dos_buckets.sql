-- Os limites seguem os tamanhos já verificados pelo cliente.
update storage.buckets
set file_size_limit = 10 * 1024 * 1024,
    allowed_mime_types = array['application/pdf','image/jpeg','image/png','image/webp','image/heic','image/heif','image/gif','image/avif']
where id = 'comprovantes';

update storage.buckets
set file_size_limit = 5 * 1024 * 1024,
    allowed_mime_types = array['image/jpeg','image/png','image/webp','image/heic','image/heif','image/gif','image/avif']
where id = 'fotos-marcas';

update storage.buckets
set file_size_limit = 50 * 1024 * 1024,
    allowed_mime_types = array['application/pdf','image/jpeg','image/png','image/webp','image/heic','image/heif','image/gif','image/avif','video/*']
where id = 'feiras';
