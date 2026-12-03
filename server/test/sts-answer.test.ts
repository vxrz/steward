import { describe, expect, it } from 'vitest';
import { parseAssumeRole } from '../src/platforms/sigv4.js';

describe('STS AssumeRole answer', () => {
  const expires = Date.UTC(2030, 0, 1, 12, 0, 0);

  it('reads the XML answer', () => {
    const xml = `<AssumeRoleResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><AssumeRoleResult><Credentials>
      <AccessKeyId>ASIAEXAMPLE</AccessKeyId><SecretAccessKey>secretExample</SecretAccessKey><SessionToken>tokenExample</SessionToken>
      <Expiration>2030-01-01T12:00:00Z</Expiration></Credentials></AssumeRoleResult></AssumeRoleResponse>`;
    expect(parseAssumeRole(xml)).toEqual({ accessKeyId: 'ASIAEXAMPLE', secretAccessKey: 'secretExample', sessionToken: 'tokenExample', expiration: expires });
  });

  it('reads the JSON answer, whose expiry is in seconds since 1970', () => {
    const json = JSON.stringify({
      AssumeRoleResponse: {
        AssumeRoleResult: {
          AssumedRoleUser: { Arn: 'arn:aws:sts::123456789012:assumed-role/steward-read/steward', AssumedRoleId: 'AROAEXAMPLE:steward' },
          Credentials: { AccessKeyId: 'ASIAEXAMPLE', SecretAccessKey: 'secretExample', SessionToken: 'tokenExample', Expiration: expires / 1000 },
          PackedPolicySize: null,
          SourceIdentity: null,
        },
        ResponseMetadata: { RequestId: '00000000-0000-4000-8000-000000000000' },
      },
    });
    expect(parseAssumeRole(json)).toEqual({ accessKeyId: 'ASIAEXAMPLE', secretAccessKey: 'secretExample', sessionToken: 'tokenExample', expiration: expires });
    expect(parseAssumeRole(json.replace(String(expires / 1000), '"2030-01-01T12:00:00Z"'))!.expiration).toBe(expires);
  });

  it('returns null for answers without complete credentials', () => {
    expect(parseAssumeRole('{"AssumeRoleResponse":{"AssumeRoleResult":{}}}')).toBeNull();
    expect(
      parseAssumeRole('{"AssumeRoleResponse":{"AssumeRoleResult":{"Credentials":{"AccessKeyId":"A","SecretAccessKey":"S","SessionToken":"T"}}}}'),
    ).toBeNull();
    expect(parseAssumeRole('{not json')).toBeNull();
    expect(parseAssumeRole('<Error><Code>AccessDenied</Code></Error>')).toBeNull();
  });
});
