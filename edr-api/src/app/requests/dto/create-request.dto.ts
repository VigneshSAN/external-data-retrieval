import { Type } from "class-transformer";
import { IsDefined, IsIn, IsNotEmpty, IsObject, IsString, ValidateNested } from "class-validator";

class RequestParameterDto {
    @IsString()
    @IsNotEmpty()
    vehicleId!: string;
}

export class CreateRequestDto {
    @IsIn(['automotive-data-center'])
    service!: string;

    @IsIn(['get-vehicle-status', 'get-service-history', 'get-recall-data'])
    operation!: string;

    @IsDefined()
    @IsObject()
    @ValidateNested()
    @Type(() => RequestParameterDto)
    parameters!: RequestParameterDto;
}