import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import crypto from 'crypto';
import { env } from './env.js';

let cachedAdminClient: SupabaseClient | null = null;
let bucketReadyPromise: Promise<boolean> | null = null;

export function getSupabaseAdmin(): SupabaseClient {
  if (cachedAdminClient) return cachedAdminClient;

  if (!env.supabaseUrl || !env.supabaseServiceRoleKey) {
    throw new Error(
      'Supabase Storage is not configured. Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env'
    );
  }

  cachedAdminClient = createClient(env.supabaseUrl, env.supabaseServiceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  return cachedAdminClient;
}

async function ensureBucketExists(supabase: SupabaseClient, bucket = env.supabaseStorageBucket): Promise<boolean> {
  if (!bucketReadyPromise) {
    bucketReadyPromise = (async () => {
      const { data, error } = await supabase.storage.getBucket(bucket);
      if (data && !error) return true;

      const { error: createError } = await supabase.storage.createBucket(bucket, {
        public: true,
        fileSizeLimit: 10 * 1024 * 1024,
      });

      if (createError && !createError.message?.toLowerCase().includes('already exists')) {
        throw new Error(`Failed to initialize Supabase bucket "${bucket}": ${createError.message}`);
      }
      return true;
    })().catch((err) => {
      bucketReadyPromise = null;
      throw err;
    });
  }
  return bucketReadyPromise;
}

export async function uploadFileToSupabase(
  buffer: Buffer | Uint8Array,
  options: { folder?: string; fileName?: string; contentType?: string; bucket?: string } = {}
) {
  const {
    folder = 'general',
    fileName = 'file',
    contentType = 'application/octet-stream',
    bucket = env.supabaseStorageBucket,
  } = options;

  const supabase = getSupabaseAdmin();
  await ensureBucketExists(supabase, bucket);

  const safeName = String(fileName).replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_+/g, '_');
  const uniquePrefix = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
  const cleanFolder = String(folder).replace(/^\/+|\/+$/g, '');
  const storagePath = cleanFolder ? `${cleanFolder}/${uniquePrefix}-${safeName}` : `${uniquePrefix}-${safeName}`;

  const { error: uploadError } = await supabase.storage.from(bucket).upload(storagePath, buffer, {
    contentType,
    upsert: false,
  });

  if (uploadError) {
    throw new Error(`Supabase upload failed: ${uploadError.message}`);
  }

  const { data: publicData } = supabase.storage.from(bucket).getPublicUrl(storagePath);

  return {
    bucket,
    path: storagePath,
    url: publicData.publicUrl,
  };
}
